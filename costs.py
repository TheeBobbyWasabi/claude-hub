"""Estimates what each chat's tokens would cost at Anthropic's list prices, from the token counts in the chat files.

Left out, because the chat files don't have them: side chats, the status checks, and the summary made when a long chat is compacted.
"""
import datetime as dt
import json
import re
import threading

import store

# Dollars per million tokens: input, 5-minute cache write, 1-hour cache write, cache read, output.
# From https://platform.claude.com/docs/en/about-claude/pricing on 2026-12-30.
PRICES = {
    "claude-fable-5-2": (8, 10, 16, .20, 40),
    "claude-fable-5-1": (10, 12.5, 20, .25, 50),
    "claude-fable-5": (10, 12.5, 20, 1, 50),
    "claude-opus-5-6": (4, 5, 8, .20, 20),
    "claude-opus-5-5": (4, 5, 8, .20, 20),
    "claude-opus-5": (5, 6.25, 10, .50, 25),
    "claude-opus-4-8": (5, 6.25, 10, .50, 25),
    "claude-opus-4-7": (5, 6.25, 10, .50, 25),
    "claude-opus-4-6": (5, 6.25, 10, .50, 25),
    "claude-opus-4-5": (5, 6.25, 10, .50, 25),
    "claude-sonnet-5-6": (2, 2.5, 4, .10, 10),
    "claude-sonnet-5-5": (2, 2.5, 4, .10, 10),
    "claude-sonnet-5": (2, 2.5, 4, .20, 10),
    "claude-sonnet-4-6": (3, 3.75, 6, .30, 15),
    "claude-sonnet-4-5": (3, 3.75, 6, .30, 15),
    "claude-haiku-5-5": (.10, .125, .20, .01, .50),
    "claude-haiku-4-5": (1, 1.25, 2, .10, 5),
}
LONG_HAIKU = (.50, .625, 1, .05, 2.50)  # Haiku 5.5 with a prompt over 100,000 tokens
SEARCH = .01  # each web search
# A model that isn't listed yet is priced like the newest one of its kind.
NEWEST = {"fable": "claude-fable-5-2", "opus": "claude-opus-5-6", "sonnet": "claude-sonnet-5-6", "haiku": "claude-haiku-5-5"}

lock = threading.Lock()
files = {}  # path: {pos, cost: {reply id: dollars}, at: {reply id: when}}
ready = False


def prices(model):
    m = re.sub(r"(-\d{8}|\[1m\])+$", "", model or "")
    return PRICES.get(m) or next((PRICES[v] for k, v in NEWEST.items() if k in m), None)


def cost(model, u):
    p = prices(model)
    if not p:
        return 0.0
    fresh, read, made = (u.get(k) or 0 for k in ("input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"))
    if p is PRICES["claude-haiku-5-5"] and fresh + read + made > 100_000:
        p = LONG_HAIKU
    hour = min(made, (u.get("cache_creation") or {}).get("ephemeral_1h_input_tokens") or 0)
    total = (fresh * p[0] + (made - hour) * p[1] + hour * p[2] + read * p[3] + (u.get("output_tokens") or 0) * p[4]) / 1e6
    if u.get("speed") == "fast":
        total *= 2
    return total + ((u.get("server_tool_use") or {}).get("web_search_requests") or 0) * SEARCH


def read(path, f):
    with open(path, "rb") as fh:
        fh.seek(f["pos"])
        for line in fh:
            if not line.endswith(b"\n"):
                break  # still being written
            f["pos"] += len(line)
            if b'"usage"' not in line or b'"assistant"' not in line:
                continue
            try:
                d = json.loads(line)
            except ValueError:
                continue
            m = d.get("message")
            if d.get("type") == "assistant" and isinstance(m, dict) and isinstance(m.get("usage"), dict):
                # One reply is stored as several lines that all repeat its token counts.
                rid = m.get("id") or d.get("uuid")
                f["cost"][rid] = cost(m.get("model"), m["usage"])
                f["at"].setdefault(rid, d.get("timestamp") or "")


def refresh():
    """Reads what was added to the chat files. The first time that is everything, which can take a while."""
    global ready
    with lock:
        seen = set()
        for top, pattern in ((store.PROJECTS, "*/*.jsonl"), (store.PROJECTS, "*/*/subagents/**/*.jsonl"), (store.ASIDE, "*.jsonl")):
            for path in top.glob(pattern):
                try:
                    size = path.stat().st_size
                    seen.add(path)
                    f = files.get(path)
                    if not f or size < f["pos"]:
                        f = files[path] = dict(pos=0, cost={}, at={})
                    if size > f["pos"]:
                        read(path, f)
                except OSError:
                    continue
        for gone in set(files) - seen:
            del files[gone]
        ready = True


def by_chat():
    """{chat id: {reply id: dollars}}, with each chat's helper agents included."""
    out = {}
    with lock:
        for path, f in files.items():
            sid = path.name.split(".")[0] if path.parent == store.ASIDE else path.stem if path.parent.parent == store.PROJECTS else path.relative_to(store.PROJECTS).parts[1]
            out.setdefault(sid, {}).update(f["cost"])
    return out


def overall():
    """Dollars for every chat together: in total, today and in the last 7 days (today included), by this machine's clock."""
    if not ready:
        return None
    every, when = {}, {}
    with lock:
        for f in files.values():
            every.update(f["cost"])
            when.update(f["at"])
    midnight = dt.datetime.now().replace(hour=0, minute=0, second=0, microsecond=0)
    since = lambda days: (midnight - dt.timedelta(days=days)).astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S")
    today, week = since(0), since(6)
    return dict(total=round(sum(every.values()), 2), today=round(sum(c for r, c in every.items() if when[r] >= today), 2),
                week=round(sum(c for r, c in every.items() if when[r] >= week), 2))


def total(family, replies):
    """Dollars for these chats together. Copies of a chat share replies, which count once."""
    every = {}
    for sid in family:
        every.update(replies.get(sid, {}))
    return round(sum(every.values()), 4)
