"""Side chats, like /btw in the terminal: a question about a chat, answered beside it.

Each question goes to a throwaway copy of the chat, so Claude knows everything said so far, even while the chat itself is
working. The copy is never saved, can't use tools, and the chat never sees it. data/side/<chat id>.json keeps the
questions and answers for the page only.

The quick chat on the home page has no chat behind it, but has the same access as a normal chat in Auto mode: files,
commands, the web and Claude's notes. The panel can't ask for approval, so anything that needs it is refused. It is only
kept in memory: gone after a day without questions, or when the hub restarts.
"""
import asyncio
import json
import logging
import os
import time
import uuid
from pathlib import Path

from aiohttp import web
from claude_agent_sdk import (
    ClaudeAgentOptions, ClaudeSDKClient, HookMatcher, PermissionResultDeny, ResultMessage, StreamEvent)

import store

FOLDER = Path(__file__).parent / "data" / "side"
KEEP, TOLD = 40, 8  # questions kept per chat; how many of the last ones a follow-up is told about
MAX_TEXT = 20_000
ASK = """<side-question>
This is a side question about the conversation so far, asked in a small panel next to it. The conversation itself carries \
on separately: do not continue its work here, and do not say you did or will do anything in it. You have no tools here, so \
answer from what you already know, briefly and directly. If it can't be answered without looking something up or changing \
something, say so in one sentence and suggest asking in the main chat.
{before}
The question:
{text}
</side-question>"""
QUICK = "quick"  # stands in for a chat id
QUICK_MODEL = os.environ.get("HUB_QUICK_MODEL", "sonnet")
QUICK_KEPT = 24 * 3600
QUICK_TIME = 900  # seconds; it may have to look around first
QUICK_PROMPT = f"""You are in Quick chat, a small panel on the user's own web page, often read on a phone. Be brief and \
direct: lead with the answer, and use plain words. You have the same access as in a normal chat: this computer, whatever \
can be reached from it, your saved notes (memory) and the web. Check your notes first; they often have the answer. The \
user's other chats are the .jsonl files under {Path.home()}/.claude/projects (large: search them, don't read them whole), \
and {FOLDER.parent}/index.json and combined.json hold their titles.

Answer questions by looking, not by changing things. Change something only when the user asks for it, and then say exactly \
what you did. This panel can't show approval prompts or questions with buttons: if something is refused or needs a \
decision, say what and suggest pressing "Continue as a chat". Suggest that too for work of more than a few minutes. Your \
process ends with your reply, so nothing in the background outlives it. Only your last message is kept, so put the whole \
answer there. Search the web when the answer may have changed, and never put personal details into a search."""
quick = dict(items=[], at=0.0)
log = logging.getLogger("hub")
busy = {}  # chat id: Side


def load(sid):
    if sid == QUICK:
        if time.time() - quick["at"] > QUICK_KEPT:
            quick["items"] = []
        return quick["items"]
    try:
        return json.loads((FOLDER / f"{sid}.json").read_text())
    except (FileNotFoundError, ValueError):
        return []


def save(sid, items):
    if sid == QUICK:
        quick.update(items=items[-KEEP:], at=time.time())
        return
    FOLDER.mkdir(mode=0o700, exist_ok=True)
    tmp = FOLDER / f"{sid}.tmp"
    tmp.write_text(json.dumps(items[-KEEP:]))
    tmp.chmod(0o600)
    tmp.replace(FOLDER / f"{sid}.json")


def forget(sid):
    if sid == QUICK:
        quick["items"] = []
        return
    (FOLDER / f"{sid}.json").unlink(missing_ok=True)


async def no_tools(data, tool_use_id, ctx):
    return {"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny",
                                   "permissionDecisionReason": "Tools are off in a side question. Answer from what you know."}}


async def no_approval(tool, tool_input, ctx):
    return PermissionResultDeny(message="This needs the user's approval, which Quick chat can't ask for. Don't try another "
                                "way: tell the user what was blocked and suggest \"Continue as a chat\".")


class Side:
    def __init__(self, sid, cwd, text, cli, tell):
        self.sid, self.cwd, self.text, self.cli, self.tell = sid, cwd, text, cli, tell
        self.live, self.client, self.stopped = "", None, False

    async def answer(self):
        old = [i for i in load(self.sid) if i.get("a")][-TOLD:]
        before = "\nEarlier questions and your answers:\n" + "\n\n".join(
            f"Q: {i['q']}\nA: {i['a']}" for i in old) + "\n" if old else ""
        both = dict(cli_path=self.cli, cwd=self.cwd, include_partial_messages=True,
                    max_buffer_size=50_000_000, extra_args={"no-session-persistence": None})
        if self.sid == QUICK:
            opts = dict(model=QUICK_MODEL, permission_mode="auto", can_use_tool=no_approval, max_turns=80,
                        setting_sources=["user", "project", "local"],
                        system_prompt={"type": "preset", "preset": "claude_code", "append": QUICK_PROMPT},
                        disallowed_tools=["AskUserQuestion", "EnterPlanMode", "ExitPlanMode", "ScheduleWakeup"])
            prompt = f"{before}\n{self.text}".strip()
        else:
            # Same tools and settings as the chat itself, so what Claude has already read of it is reused; the hook blocks their use.
            opts = dict(permission_mode="default", resume=self.sid, fork_session=True, session_id=str(uuid.uuid4()), max_turns=4,
                        setting_sources=["user", "project", "local"], system_prompt={"type": "preset", "preset": "claude_code"},
                        hooks={"PreToolUse": [HookMatcher(hooks=[no_tools])]})
            prompt = ASK.format(before=before, text=self.text)
        client = ClaudeSDKClient(ClaudeAgentOptions(**both, **opts))
        text, error = "", ""
        try:
            await client.connect()
            self.client = client
            if self.stopped:
                return "", "Stopped."
            await client.query(prompt)
            async for m in client.receive_response():
                if isinstance(m, StreamEvent) and not m.parent_tool_use_id:
                    e = m.event
                    if e.get("type") == "message_start":
                        self.live = ""
                    elif e.get("type") == "content_block_delta" and e["delta"].get("type") == "text_delta":
                        self.live += e["delta"]["text"]
                        self.tell("side", self.sid, text=self.live)
                elif isinstance(m, ResultMessage):
                    if m.is_error:
                        error = m.result or "; ".join(m.errors or []) or m.subtype
                    else:
                        text = m.result or self.live
        finally:
            self.client = None
            await client.disconnect()
        return (self.live, "" if self.live else "Stopped.") if self.stopped else (text, error)

    async def work(self):
        text = error = ""
        try:
            text, error = await asyncio.wait_for(self.answer(), QUICK_TIME if self.sid == QUICK else 300)
        except asyncio.TimeoutError:
            error = "This took too long. Try again."
        except Exception as e:
            log.exception("side question in %s failed", self.sid)
            error = str(e) or type(e).__name__
        finally:
            busy.pop(self.sid, None)
            if not text and not error:
                error = "No answer came back. Try again."
            save(self.sid, load(self.sid) + [dict(id=uuid.uuid4().hex, q=self.text, a=text, error=error[:600])])
            self.tell("side", self.sid, done=True)


def routes(chats, tell, cli):
    r = web.RouteTableDef()

    def no(text, status=400):
        return web.json_response(dict(error=text), status=status)

    @r.get("/api/side/{id}")
    async def view(req):
        sid = req.match_info["id"]
        if sid != QUICK and not store.UUID.match(sid):
            return no("No such chat", 404)
        b = busy.get(sid)
        return web.json_response(dict(items=load(sid), now=dict(q=b.text, live=b.live) if b else None))

    @r.post("/api/side")
    async def ask(req):
        d = await req.json()
        sid, text = d.get("chat"), str(d.get("text") or "").strip()
        if not text or len(text) > MAX_TEXT:
            return no("Nothing to ask" if not text else "That question is too long.")
        # The quick chat runs in the home folder, where the user's notes and settings apply.
        c = dict(into=None, removed=None, path=True, cwd=str(Path.home())) if sid == QUICK else (await chats()).get(sid)
        if not c:
            return no("No such chat", 404)
        if c["into"] or c["removed"]:
            return no("Side chats only work in a chat you're using.", 409)
        if not c["path"]:
            return no("This chat is only just starting. Try again in a moment.", 409)
        if not Path(c["cwd"]).is_dir():
            return no(f"This chat's folder no longer exists: {c['cwd']}", 409)
        if sid in busy:
            return no("The last side question is still being answered.", 409)
        if len(busy) >= 3:
            return no("Other side questions are still being answered. Try again in a moment.", 409)
        b = busy[sid] = Side(sid, c["cwd"], text, cli, tell)
        b.task = asyncio.create_task(b.work())
        tell("side", sid, text="")
        return web.json_response({})

    @r.post("/api/side/stop")
    async def stop(req):
        b = busy.get((await req.json()).get("chat"))
        if b:
            b.stopped = True
            if b.client:
                await b.client.interrupt()
        return web.json_response({})

    @r.post("/api/side/clear")
    async def clear(req):
        sid = str((await req.json()).get("chat"))
        if (sid != QUICK and not store.UUID.match(sid)) or sid in busy:
            return no("Wait for the answer first.", 409)
        forget(sid)
        tell("side", sid, done=True)
        return web.json_response({})
    return r
