"""Fails if the changes about to be committed contain private text. Says where, never what.

Checked: everything in data/settings.json, the hub's password and key, home network addresses, common key formats,
and any words listed one per line in data/private-words.
"""
import re
import subprocess
import sys
from pathlib import Path

import settings

DATA = Path(__file__).parent / "data"
SHAPES = re.compile(
    r"192\.168\.\d+\.\d+|\b10\.\d+\.\d+\.\d+\b|gh[opsur]_\w{20}|github_pat_\w{20}|sk-ant-[\w-]{10}|AIza[\w-]{30}"
    r"|-----BEGIN [A-Z ]*PRIVATE KEY|eyJ[\w-]{20,}\.eyJ")
words = set()
for name in ("pc", "homelab2", "origins"):
    for w in settings.get(name).split(","):
        words |= {w, w.split("@")[-1], ".".join(w.split(".")[-2:]) if "@" not in w else w}
for name in ("password", "cookie-key", "private-words"):
    if (DATA / name).exists():
        words |= set((DATA / name).read_text().split("\n"))
words = {w.strip().lower() for w in words if len(w.strip()) > 3}

bad, file, line = 0, "", 0
diff = subprocess.run(["git", "diff", "--cached", "-U0", "--no-color", "--no-ext-diff"], capture_output=True, check=True).stdout
for s in diff.decode(errors="replace").split("\n"):
    if s.startswith("+++ "):
        file = s[6:]
    elif s.startswith("@@"):
        line = int(re.search(r"\+(\d+)", s)[1])
    elif s.startswith("+"):
        if SHAPES.search(s) or any(w in s.lower() for w in words):
            print(f"private text in {file} line {line}")
            bad = 1
        line += 1
sys.exit(bad)
