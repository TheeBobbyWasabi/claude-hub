"""Copies new and continued chats from the user's PC to this machine. Run every few minutes by claude-hub-pc.timer.

It never writes to the PC. A chat continued in both places becomes two chats, so nothing is lost.
data/pc-sync.json: {PC chat id: {here: id on this machine, size, sha: what was copied so far, local: file size here after that}}
"""
import asyncio
import fcntl
import hashlib
import json
import os
import re
import subprocess
import sys
import time
import uuid
from pathlib import Path

from claude_agent_sdk import rename_session

import combine
import settings
import store

PC = os.environ.get("HUB_PC") or settings.get("pc") or sys.exit("no PC set in data/settings.json")
DATA = combine.DATA
STATE = DATA / "pc-sync.json"
HOME = Path.home()
CHATS = store.PROJECTS / store.munge(str(HOME))  # every PC chat is filed here, so it can be continued from the home folder
SKIP = settings.get("pc_skip", "^-tmp")  # folders whose chats are left out, such as ones started by scripts
QUIET = 90  # seconds without changes before a chat is copied, so replies are not cut in half
SSH = ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=4", "-o", "ServerAliveInterval=5", "-o", "ServerAliveCountMax=3", PC]

LIST = r'''
import glob,hashlib,json,os,re,sys,time
known=json.loads(sys.argv[1]); out=[]
for f in glob.glob(os.path.expanduser("~/.claude/projects/*/*.jsonl")):
    folder,i=f.split("/")[-2],os.path.basename(f)[:-6]
    if re.search(sys.argv[2],folder) or not re.fullmatch(r"[0-9a-f-]{36}",i): continue
    s=os.stat(f); d=dict(id=i,path=f,size=s.st_size,quiet=time.time()-s.st_mtime)
    k=known.get(i)
    if k is not None and s.st_size!=k:
        h=hashlib.sha256(); left=k
        with open(f,"rb") as fh:
            while left>0:
                b=fh.read(min(left,1<<20))
                if not b: break
                h.update(b); left-=len(b)
        d["sha"]=h.hexdigest()
    out.append(d)
print(json.dumps(out))
'''


def quote(s):
    return "'" + s.replace("'", "'\\''") + "'"


def on_pc(script, *args):
    """Runs Python on the PC. Its login shell is fish, so the script goes in through stdin."""
    p = subprocess.run([*SSH, "python3 -I - " + " ".join(quote(a) for a in args)], input=script.encode(),
                       capture_output=True, timeout=300)
    if p.returncode:
        raise ConnectionError(p.stderr.decode(errors="replace")[-300:])
    return p.stdout


def fetch(path, start):
    """The PC file from byte `start` on, up to its last complete line."""
    b = on_pc("import sys\nf=open(sys.argv[1],'rb');f.seek(int(sys.argv[2]))\nimport shutil\n"
              "shutil.copyfileobj(f,sys.stdout.buffer)", path, str(start))
    return b[:b.rfind(b"\n") + 1]


def head_sha(path, size):
    return on_pc("import sys,hashlib\nh=hashlib.sha256();n=int(sys.argv[2])\nwith open(sys.argv[1],'rb') as f:\n"
                 " while n>0:\n  b=f.read(min(n,1<<20))\n  if not b: break\n  h.update(b);n-=len(b)\nprint(h.hexdigest())",
                 path, str(size)).decode().strip()


def write(p, text):
    tmp = p.with_suffix(".tmp")
    tmp.write_text(text)
    tmp.chmod(0o600)
    tmp.replace(p)


def load():
    try:
        return json.loads(STATE.read_text())
    except FileNotFoundError:
        return {}


def added_here(f, start):
    """What was added to our copy since the last sync: (was the chat continued here, name given here or '')."""
    talked, name = False, ""
    with open(f, "rb") as fh:
        fh.seek(start)
        for line in fh:
            try:
                d = json.loads(line)
            except ValueError:
                return True, name
            talked = talked or d.get("type") in ("user", "assistant")
            if d.get("type") == "custom-title":
                name = d.get("customTitle") or name
    return talked, name


def record(f):
    r = dict(id=f.stem, path=str(f), pos=0, custom="", ai="", cwd="", first="", recent=[], count=0, updated="")
    store.Index._read(f, r)
    return r


def new_copy(data, old_id, name=""):
    """Files PC chat text as a new chat here. Returns (id, file). Keeps the PC's id unless it is taken."""
    sid = old_id
    if (CHATS / f"{sid}.jsonl").exists():
        sid = str(uuid.uuid4())
        data = data.replace(old_id.encode(), sid.encode())
    tmp, f = DATA / "pc-incoming.tmp", CHATS / f"{sid}.jsonl"
    tmp.write_bytes(data)
    tmp.chmod(0o600)
    if not record(tmp)["count"]:  # nothing the user typed
        tmp.unlink()
        return None, None
    write(combine.FROM_PC, json.dumps(sorted(combine.from_pc() | {sid})))
    tmp.replace(f)
    if name:
        rename_session(sid, name, str(HOME))
    return sid, f


def side_files(path, sid):
    """Long command outputs and helper chats are kept in a folder next to the chat."""
    folder, old = path.rsplit("/", 1)
    old = old[:-6]
    b = on_pc("import sys,tarfile,os\nos.chdir(sys.argv[1])\nif os.path.isdir(sys.argv[2]):\n"
              " t=tarfile.open(fileobj=sys.stdout.buffer,mode='w|');t.add(sys.argv[2]);t.close()", folder, old)
    if b:
        dest = CHATS / sid
        dest.mkdir(mode=0o700, exist_ok=True)
        subprocess.run(["tar", "xf", "-", "-C", str(dest), "--strip-components=1"], input=b, check=True)


async def refresh_summary(sid):
    """A chat combined into another one went on at the PC: give the main chat the newer version."""
    if sid not in combine.load():
        return
    summary = await combine.summarize(r := record(CHATS / f"{sid}.jsonl"))
    d = combine.load()
    if sid in d:
        d[sid].update(summary=summary, updated=r["updated"], told=False)
        combine.save(d)


async def sync():
    state = load()
    try:
        found = json.loads(on_pc(LIST, json.dumps({i: s["size"] for i, s in state.items()}), SKIP))
    except (ConnectionError, subprocess.TimeoutExpired) as e:
        if "-v" in sys.argv:
            print("The PC can't be reached:", str(e).strip()[:200])
        return
    busy = store.open_sessions()
    for c in found:
        try:
            said = await one(c, state, busy)
        except (ConnectionError, subprocess.TimeoutExpired):
            print("lost the PC partway; the rest follows next time")
            return
        except Exception as e:  # one odd chat must not hold up the others
            print("could not copy", c["id"], type(e).__name__, str(e)[:200])
            continue
        if said:
            print(said, c["id"])
            write(STATE, json.dumps(state))


async def one(c, state, busy):
    i, s = c["id"], state.get(c["id"])
    if c["quiet"] < QUIET or (s and s["size"] == c["size"]):
        return None
    if not s:
        data = fetch(c["path"], 0)
        sid, f = new_copy(data, i)
        if not sid:
            return None
        side_files(c["path"], sid)
        state[i] = dict(here=sid, size=len(data), sha=hashlib.sha256(data).hexdigest(), local=len(data))
        return "copied"
    f = CHATS / f"{s['here']}.jsonl"
    if not f.exists():
        return None  # deleted from the hub: it stays deleted
    if s["here"] in busy:
        return None  # in use here; look again next time
    talked, name = added_here(f, s["local"])
    whole = c.get("sha") != s["sha"]  # the PC file was rewritten rather than added to
    if not talked and not whole:
        more = fetch(c["path"], s["size"])
        if not more:
            return None
        name = name or s.get("name", "")
        with open(f, "ab") as out:
            out.write(more.replace(i.encode(), s["here"].encode()) if s["here"] != i else more)
        side_files(c["path"], s["here"])
        size = s["size"] + len(more)
        s.update(size=size, sha=head_sha(c["path"], size), local=f.stat().st_size, name=name)
        if name and record(f)["custom"] != name:
            rename_session(s["here"], name, str(HOME))  # keep the name given here
        try:
            await refresh_summary(s["here"])
        except Exception as e:
            print("summary not refreshed for", s["here"], str(e)[:200])
        return "updated"
    # Continued in both places (or rewritten): the PC's version becomes a chat of its own.
    data = fetch(c["path"], 0)
    title = store.title_of(record(f))
    sid, _ = new_copy(data, i, (title + " (continued on the PC)")[:100])
    if not sid:
        return None
    side_files(c["path"], sid)
    state[i] = dict(here=sid, size=len(data), sha=hashlib.sha256(data).hexdigest(), local=(CHATS / f"{sid}.jsonl").stat().st_size,
                    name=(title + " (continued on the PC)")[:100])
    return "continued in both places, so kept as two chats:"


if __name__ == "__main__":
    os.umask(0o077)
    lock = open(DATA / "pc-sync.lock", "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        sys.exit("already running")
    asyncio.run(sync())
