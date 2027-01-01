"""Reads Claude Code's own chat files (~/.claude/projects). Never writes to them."""
import json
import os
import re
import threading
from pathlib import Path

CLAUDE = Path.home() / ".claude"
PROJECTS = CLAUDE / "projects"
CACHE = Path(__file__).parent / "data" / "index.json"
CACHE_VERSION = 3
EDITS = Path(__file__).parent / "data" / "edits.json"  # {chat: [[start, end], ...]}: parts of its file replaced by an edit
ASIDE = EDITS.parent / "edited"  # whole chat files whose first message was edited
UUID = re.compile(r"^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$")
# Lines Claude Code stores as "user" that the user did not type.
NOT_TYPED = re.compile(
    r"^\s*(<(command-|bash-|local-command|task-notification|system-reminder|agent-message|user-prompt-submit)"
    r"|\[Request interrupted|Caveat: The messages below|Another Claude session sent)")


def text_of(content):
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(b.get("text", "") for b in content if isinstance(b, dict) and b.get("type") == "text")
    return ""


def image_blocks(content):
    return [b for b in content if isinstance(b, dict) and b.get("type") == "image"
            and (b.get("source") or {}).get("type") == "base64"] if isinstance(content, list) else []


def as_user(d):
    """A message Claude read in the middle of a reply is filed as an attachment. This gives it the form of any other message."""
    a = d.get("attachment") or {}
    if d.get("type") != "attachment" or a.get("type") != "queued_command" or a.get("commandMode") != "prompt":
        return d
    return {**d, "type": "user", "message": {"role": "user", "content": a.get("prompt")},
            "origin": a.get("origin"), "isMeta": a.get("isMeta")}


def image_at(path, offset, n):
    """Image number n of the transcript line starting at byte `offset`: (type, base64)."""
    with open(path, "rb") as fh:
        fh.seek(offset)
        d = as_user(json.loads(fh.readline()))
    src = image_blocks(d["message"]["content"])[n]["source"]
    return src["media_type"], src["data"]


def typed_text(d):
    """What the user typed in this transcript line, or '' if it is something else."""
    if d.get("type") != "user" or d.get("isMeta") or d.get("isSidechain") or d.get("isCompactSummary"):
        return ""
    if (d.get("origin") or {}).get("kind") in ("task-notification", "peer", "agent"):
        return ""
    t = text_of((d.get("message") or {}).get("content")).strip()
    t = re.sub(r"<system-reminder[\s\S]*?</system-reminder[^>]*>", "", t).strip()
    if not t and image_blocks((d.get("message") or {}).get("content")):
        return "[Image]"
    return "" if not t or NOT_TYPED.match(t) else t


def edits():
    try:
        return json.loads(EDITS.read_text())
    except (OSError, ValueError):
        return {}


def hidden(sid, at):
    return any(a <= at < b for a, b in edits().get(sid, ()))


def save_edits(sid, ranges):
    d = edits()
    d[sid] = ranges
    tmp = EDITS.with_suffix(".tmp")
    tmp.write_text(json.dumps({k: v for k, v in d.items() if v}))
    tmp.chmod(0o600)
    tmp.replace(EDITS)


def spot(path, uid):
    """Where a typed message is in its chat file, as (offset, id of the line before it in the conversation).

    None if it can't be rewound to: it is gone, or Claude's memory of that part has been summarized since.
    """
    found, offset, sid = None, 0, Path(path).stem
    want = f'"uuid":"{uid}"'.encode()
    with open(path, "rb") as fh:
        for line in fh:
            if found and b'"isCompactSummary":true' in line:
                return None
            if not found and want in line:
                d = as_user(json.loads(line))
                if d.get("uuid") == uid and typed_text(d) and not hidden(sid, offset):
                    found = (offset, d.get("parentUuid"))
            offset += len(line)
    return found


def munge(cwd):
    return re.sub(r"[^a-zA-Z0-9]", "-", cwd)


class Index:
    """One small record per chat. Only newly added bytes are read on each refresh."""

    def __init__(self):
        self.lock = threading.Lock()
        self.rec = {}
        try:
            saved = json.loads(CACHE.read_text())
            if saved.get("v") == CACHE_VERSION:
                self.rec = saved["rec"]
        except (OSError, ValueError, KeyError):
            pass

    def refresh(self):
        with self.lock:
            seen, dirty = set(), False
            for f in PROJECTS.glob("*/*.jsonl"):
                if not UUID.match(f.stem):
                    continue
                try:
                    st = f.stat()
                except OSError:
                    continue
                seen.add(f.stem)
                r = self.rec.get(f.stem)
                if r and r["path"] == str(f) and r["size"] == st.st_size:
                    continue
                if not r or r["path"] != str(f) or st.st_size < r["pos"]:
                    r = dict(id=f.stem, path=str(f), pos=0, custom="", ai="", cwd="", first="",
                             recent=[], count=0, updated="")
                try:
                    self._read(f, r)
                except OSError:
                    continue
                r["size"] = st.st_size
                self.rec[f.stem] = r
                dirty = True
            for gone in set(self.rec) - seen:
                del self.rec[gone]
                dirty = True
            if dirty:
                tmp = CACHE.with_suffix(".tmp")
                tmp.write_text(json.dumps({"v": CACHE_VERSION, "rec": self.rec}))
                tmp.chmod(0o600)
                tmp.replace(CACHE)
            return list(self.rec.values())

    @staticmethod
    def _read(f, r):
        folder, cuts = f.parent.name, edits().get(f.stem, ())
        with open(f, "rb") as fh:
            fh.seek(r["pos"])
            for line in fh:
                if not line.endswith(b"\n"):
                    break  # still being written; pick it up next time
                at = r["pos"]
                r["pos"] += len(line)
                head = line[:4000]
                title = b'-title"' in head
                user = b'"type":"user"' in head or b'"role":"user"' in head or b'"queued_command"' in head
                if not (title or user):
                    continue
                try:
                    d = as_user(json.loads(line))
                except ValueError:
                    continue
                if d.get("type") == "custom-title":
                    r["custom"] = d.get("customTitle") or ""
                elif d.get("type") == "ai-title":
                    r["ai"] = d.get("aiTitle") or r["ai"]
                elif d.get("type") == "user":
                    cwd = d.get("cwd") or ""
                    # Resuming only works from the folder the chat is filed under.
                    if cwd and (munge(cwd) == folder or not r["cwd"]):
                        r["cwd"] = cwd
                    t = typed_text(d)
                    if t and not any(a <= at < b for a, b in cuts):
                        r["first"] = r["first"] or t[:400]
                        r["recent"] = (r["recent"] + [t[:300]])[-6:]
                        r["count"] += 1
                        r["updated"] = max(d.get("timestamp") or "", r["updated"])


def title_of(r):
    return r["custom"] or r["ai"] or " ".join(r["first"].split())[:70] or "Untitled chat"


def open_sessions():
    """Chats some running Claude process has open: {session id: pid}."""
    out = {}
    for f in (CLAUDE / "sessions").glob("*.json"):
        try:
            d = json.loads(f.read_text())
            pid = int(d["pid"])
            os.kill(pid, 0)
            # Field 22 of stat is the start time; it catches a reused pid.
            start = Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()[19]
            if d.get("procStart") in (None, start):
                out[d["sessionId"]] = pid
        except (OSError, ValueError, KeyError, IndexError):
            continue
    return out


def busy_sessions():
    """Chats a running Claude process is working in right now."""
    out = set()
    for f in (CLAUDE / "sessions").glob("*.json"):
        try:
            d = json.loads(f.read_text())
            if d.get("status") == "busy":
                out.add(d["sessionId"])
        except (OSError, ValueError, KeyError):
            continue
    return out & set(open_sessions())


def tool_detail(i):
    if not isinstance(i, dict):
        return ""
    for k in ("description", "command", "file_path", "path", "pattern", "url", "query", "prompt", "skill"):
        if i.get(k):
            return " ".join(str(i[k]).split())[:160]
    return ""


def clip(s, n=4000):
    return s if len(s) <= n else s[:n] + f"\n… {len(s) - n} more characters"


def messages(path, before=None, want=50):
    """The last `want` or so items that end before byte `before`, and where they start."""
    end = before if before is not None else os.path.getsize(path)
    cuts = edits().get(Path(path).stem, ())
    span = 2_000_000
    while True:
        start = max(0, end - span)
        with open(path, "rb") as fh:
            fh.seek(start)
            raw = fh.read(end - start)
        if start:
            cut = raw.find(b"\n") + 1
            start, raw = (start + cut, raw[cut:]) if cut else (start, b"")
        items = parse(raw, start, cuts)
        if start == 0 or span >= 64_000_000 or sum(i["kind"] != "tool" for i in items) >= want:
            return items, start
        span *= 3


def parse(raw, offset=0, cuts=()):
    items, tools = [], {}
    for line in raw.split(b"\n"):
        at, offset = offset, offset + len(line) + 1
        if any(a <= at < b for a, b in cuts):
            continue
        head = line[:4000]
        if b'"role":"' not in head and b'"type":"user"' not in head and b'"type":"assistant"' not in head \
                and b'"queued_command"' not in head:
            continue
        try:
            d = as_user(json.loads(line))
        except ValueError:
            continue
        if d.get("isSidechain") or d.get("type") not in ("user", "assistant"):
            continue
        uid, ts = d.get("uuid") or "", d.get("timestamp") or ""
        content = (d.get("message") or {}).get("content")
        if d["type"] == "assistant" and text_of(content).strip() == "No response requested.":
            continue  # filler Claude Code writes after a stopped reply
        if d["type"] == "assistant":
            for n, b in enumerate(content if isinstance(content, list) else []):
                if b.get("type") == "text" and b.get("text", "").strip():
                    items.append(dict(id=f"{uid}{n}", kind="claude", text=b["text"], ts=ts))
                elif b.get("type") == "tool_use":
                    it = dict(id=b.get("id") or f"{uid}{n}", kind="tool", name=b.get("name", ""), ts=ts,
                              detail=tool_detail(b.get("input")), result=None, error=False,
                              input=clip(json.dumps(b.get("input"), indent=1, ensure_ascii=False)))
                    tools[it["id"]] = it
                    items.append(it)
            continue
        for b in content if isinstance(content, list) else []:
            if b.get("type") == "tool_result" and b.get("tool_use_id") in tools:
                it = tools[b["tool_use_id"]]
                it["result"], it["error"] = clip(text_of(b.get("content"))), bool(b.get("is_error"))
        if d.get("isCompactSummary"):
            items.append(dict(id=uid, kind="note", text="Earlier messages were summarized here", ts=ts))
        elif typed_text(d):
            text, images = typed_text(d), [f"{at}-{n}" for n in range(len(image_blocks(content)))]
            if images:
                text = re.sub(r"\[Image( #\d+)?\]\s*", "", text).strip()
            items.append(dict(id=uid, kind="you", text=text, ts=ts, images=images))
    return items
