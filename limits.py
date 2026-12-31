"""How much of the Claude plan's 5-hour and weekly limits is used, as Claude Code's own /usage reports it. Costs no tokens."""
import asyncio
import json
import logging
import time
from pathlib import Path

DATA = Path(__file__).parent / "data"
FRESH = 90  # seconds before it is asked for again
log = logging.getLogger("hub")
last = dict(at=0.0, tried=0.0, view=None)
lock = asyncio.Lock()


async def ask(cli):
    p = await asyncio.create_subprocess_exec(
        cli, "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
        "--no-session-persistence", "--setting-sources=", "--strict-mcp-config", cwd=str(DATA), limit=10_000_000,
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
    try:
        for name in ("initialize", "get_usage"):
            line = dict(type="control_request", request_id=name, request=dict(subtype=name))
            p.stdin.write(json.dumps(line).encode() + b"\n")
        await p.stdin.drain()
        async for line in p.stdout:
            r = json.loads(line).get("response") or {}
            if r.get("request_id") == "get_usage":
                if r.get("subtype") != "success":
                    raise RuntimeError(str(r.get("error"))[:200])
                return r["response"]
        raise RuntimeError("no answer")
    finally:
        if p.returncode is None:
            p.kill()
        await p.wait()


def tidy(d):
    got = d.get("rate_limits") or {}
    out = [dict(name=name, percent=w["utilization"], resets=w.get("resets_at"))
           for key, name in (("five_hour", "5-hour limit"), ("seven_day", "Weekly limit"),
                             ("seven_day_opus", "Weekly Opus limit"), ("seven_day_sonnet", "Weekly Sonnet limit"))
           if (w := got.get(key)) and w.get("utilization") is not None]
    extra, x = None, got.get("extra_usage") or {}
    if x.get("is_enabled"):
        unit = 10 ** (x.get("decimal_places") or 0)
        extra = dict(spent=(x.get("used_credits") or 0) / unit, currency=x.get("currency") or "USD",
                     limit=x["monthly_limit"] / unit if x.get("monthly_limit") is not None else None)
    return dict(limits=out, extra=extra)


async def view(cli):
    async with lock:
        if time.time() - last["tried"] > FRESH:
            last["tried"] = time.time()
            try:
                last.update(view=tidy(await asyncio.wait_for(ask(cli), 25)), at=time.time())
            except Exception as e:
                log.warning("usage limits: %s", str(e) or type(e).__name__)
    return dict(last["view"] or dict(limits=[], extra=None), age=round(time.time() - last["at"]))
