"""Terminals in the page: one per machine, kept running while the page is closed. Only signed-in pages reach this (hub.guard)."""
import asyncio
import fcntl
import json
import logging
import os
import pwd
import signal
import struct
import termios
import time
from urllib.parse import urlparse

from aiohttp import WSMsgType, web

import settings

ME = pwd.getpwuid(os.getuid())
SSH = ["ssh", "-t", "-o", "ConnectTimeout=6", "-o", "ServerAliveInterval=20", "-o", "ServerAliveCountMax=3"]
# Naming the shell skips the server's login message; the PC's fastfetch greeting is emptied for these terminals only.
HOSTS = {"homelab1": [ME.pw_shell, "-l"]}
if settings.get("homelab2"):
    HOSTS["homelab2"] = [*SSH, settings.get("homelab2"), "exec bash -l"]
if settings.get("pc"):
    HOSTS["pc"] = [*SSH, settings.get("pc"), settings.get("pc_shell", "exec bash -l")]
# Other sites, including others on the same domain, must not be able to open a terminal with your sign-in.
ORIGINS = set((os.environ.get("HUB_ORIGINS") or settings.get("origins")).split(","))
KEEP = 300_000  # bytes of output shown again when the page comes back
IDLE = 4 * 3600  # seconds without a page and without output before a terminal is closed
log = logging.getLogger("hub")
open_terms = {}


class Term:
    def __init__(self, host):
        self.host, self.buf, self.ws, self.last = host, bytearray(), None, time.time()
        self.proc = self.fd = self.task = None
        self.turn = asyncio.Lock()  # output is saved and sent in one step, so a returning page sees it in order

    async def start(self, cols, rows):
        self.fd, tty = os.openpty()
        self.size(cols, rows)
        env = {k: os.environ[k] for k in ("LANG", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS") if k in os.environ}
        env.setdefault("LANG", "C.UTF-8")
        env.setdefault("XDG_RUNTIME_DIR", f"/run/user/{ME.pw_uid}")
        env.update(HOME=ME.pw_dir, USER=ME.pw_name, LOGNAME=ME.pw_name, SHELL=ME.pw_shell, TERM="xterm-256color",
                   COLORTERM="truecolor", PATH=f"{ME.pw_dir}/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin")

        def own_terminal():
            os.setsid()
            fcntl.ioctl(0, termios.TIOCSCTTY, 0)
        try:
            self.proc = await asyncio.create_subprocess_exec(
                *HOSTS[self.host], stdin=tty, stdout=tty, stderr=tty, cwd=ME.pw_dir, env=env, preexec_fn=own_terminal)
        finally:
            os.close(tty)
        os.set_blocking(self.fd, False)
        self.task = asyncio.create_task(self.pump())

    def size(self, cols, rows):
        cols, rows = max(20, min(500, int(cols))), max(4, min(300, int(rows)))
        fcntl.ioctl(self.fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))

    async def readable(self):
        loop, f = asyncio.get_running_loop(), asyncio.get_running_loop().create_future()
        loop.add_reader(self.fd, lambda: f.done() or f.set_result(None))
        try:
            await f
        finally:
            loop.remove_reader(self.fd)

    async def pump(self):
        """Terminal to page. A slow page slows the program down instead of filling memory."""
        try:
            while True:
                await self.readable()
                try:
                    data = os.read(self.fd, 65536)
                except BlockingIOError:
                    continue
                except OSError:  # the shell has ended
                    break
                if not data:
                    break
                self.last = time.time()
                async with self.turn:
                    self.buf += data
                    if len(self.buf) > KEEP * 2:
                        del self.buf[:len(self.buf) - KEEP]
                    ws = self.ws
                    if ws:
                        try:
                            await asyncio.wait_for(ws.send_bytes(data), 15)
                        except (asyncio.TimeoutError, ConnectionError, RuntimeError):
                            if self.ws is ws:
                                self.ws = None
        finally:
            if open_terms.get(self.host) is self:
                del open_terms[self.host]
            self.hang_up()
            os.close(self.fd)
            ws, self.ws = self.ws, None
            if ws and not ws.closed:
                await ws.close(code=4000, message=b"ended")
            await self.proc.wait()

    async def write(self, data):
        while data:
            try:
                data = data[os.write(self.fd, data):]
            except BlockingIOError:
                await asyncio.sleep(.01)
            except OSError:
                return

    def hang_up(self):
        try:
            os.killpg(self.proc.pid, signal.SIGHUP)
        except ProcessLookupError:
            pass


async def connect(req):
    """WebSocket. Page sends {in: text}, {size: [cols, rows]} or {end: true}; it gets raw output back."""
    host, origin = req.match_info["host"], urlparse(req.headers.get("Origin", "")).netloc
    if host not in HOSTS or not origin or (origin != req.host and origin not in ORIGINS):
        return web.json_response(dict(error="No terminal here"), status=403)
    ws = web.WebSocketResponse(heartbeat=25, max_msg_size=1_000_000)
    await ws.prepare(req)
    t = None
    try:
        cols, rows = (int(req.query.get(k, d)) for k, d in (("cols", 80), ("rows", 24)))
        t = open_terms.get(host)
        fresh = t is None
        if fresh:
            t = open_terms[host] = Term(host)
            try:
                await t.start(cols, rows)
            except Exception:
                open_terms.pop(host, None)
                raise
        elif t.fd is None:
            return ws  # still starting for another page
        old, t.ws = t.ws, None
        if old and not old.closed:
            await old.close(code=4001, message=b"moved")  # one page at a time: two would both answer the shell
        async with t.turn:  # what happened before goes out whole, ahead of any new output
            before, t.ws = bytes(t.buf[-KEEP:]), ws
            await ws.send_str(json.dumps(dict(before=len(before), fresh=fresh)))
            if before:
                await ws.send_bytes(before)
        t.size(cols, rows)
        async for m in ws:
            if m.type != WSMsgType.TEXT:
                continue
            d = json.loads(m.data)
            if t.ws is not ws:
                break
            if "in" in d:
                await t.write(str(d["in"]).encode())
            elif "size" in d:
                t.size(*d["size"][:2])
            elif d.get("end"):
                t.hang_up()
    except (ValueError, TypeError, KeyError, ConnectionError, OSError) as e:
        log.warning("terminal %s: %s", host, type(e).__name__)
    finally:
        if t and t.ws is ws:
            t.ws, t.last = None, time.time()
        if not ws.closed:
            await ws.close()
    return ws


async def tidy_loop():
    while True:
        await asyncio.sleep(60)
        for t in list(open_terms.values()):
            try:
                resting = t.host == "homelab1" and os.tcgetpgrp(t.fd) == t.proc.pid  # just a prompt, nothing running
            except (OSError, TypeError):
                resting = False
            if not t.ws and t.proc and time.time() - t.last > (1800 if resting else IDLE):
                t.hang_up()


async def close_all(app=None):
    for t in list(open_terms.values()):
        if t.proc:
            t.hang_up()


async def which(req):
    return web.json_response([h for h in HOSTS if h in open_terms])


async def end_all(req):
    await close_all()
    return web.json_response({})
