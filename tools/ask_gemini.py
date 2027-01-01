#!/usr/bin/env python3
"""Asks Google's Gemini for a second opinion and prints its answer.

Usage: ask_gemini.py [--best] [--file PATH]... <<'EOF'
question, with all the background it needs: Gemini sees nothing else
EOF
--file  attach a picture, PDF or text file (repeat for more)
--best  Google's strongest model; needs a key with billing, otherwise the free one answers
The key is in data/gemini-key. Nothing that looks like a password or key is sent.
"""
import argparse
import base64
import json
import mimetypes
import os
import re
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
KEY = Path(os.environ.get("GEMINI_KEY_FILE", HERE / "data/gemini-key"))
URL = os.environ.get("GEMINI_URL", "https://generativelanguage.googleapis.com/v1beta/models")
# Best first. The newest free model is often overloaded, so the next one answers instead.
FREE, BEST = ("gemini-3.8-flash", "gemini-3.6-flash", "gemini-3-flash-preview", "gemini-3.5-flash-lite"), "gemini-4-carbon"
WAIT = 110  # seconds in all: Claude's own limit for a command is 120
MAX = 14_000_000  # bytes of attachments; Google takes about 20 MB per request once encoded
SECRET = re.compile(
    r"gh[opsur]_\w{20}|github_pat_\w{20}|sk-[\w-]{20}|AIza[\w-]{30}|AKIA[0-9A-Z]{16}|xox[abpr]-[\w-]{10}|eyJ[\w-]{15,}\.eyJ"
    r"|-----BEGIN [A-Z ]*PRIVATE KEY"
    r"|(?:password|passwd|secret|token|api[_-]?key)[\"']?\s*[:=]\s*[\"']?(?![\"'<$\[{(*]|os\.|process\.|None|null|your|example)[^\s\"',;]{8,}", re.I)
PRIVATE_FILE = re.compile(r"(^|/)(\.env[^/]*|\.ssh|\.credentials\.json|credentials[^/]*|secrets?\.[^/]+|id_(rsa|ed25519)[^/]*|[^/]*\.(key|pem)|gemini-key)(/|$)", re.I)


def stop(why):
    sys.exit(f"Not asked: {why}")


def safe(text, where):
    m = SECRET.search(text)
    if m:
        stop(f"{where} has what looks like a password or key on line {text.count(chr(10), 0, m.start()) + 1}. Take it out and ask again.")
    return text


def attach(name):
    p = Path(name).expanduser().resolve()
    if PRIVATE_FILE.search(str(p)):
        stop(f"{p.name} is a file that usually holds secrets.")
    if not p.is_file():
        stop(f"there is no file {p}")
    data, kind = p.read_bytes(), mimetypes.guess_type(p.name)[0] or ""
    if kind.startswith("image/") and kind != "image/svg+xml" or kind == "application/pdf":
        return len(data), [{"text": f"Attached file {p.name}:"}, {"inline_data": {"mime_type": kind, "data": base64.b64encode(data).decode()}}]
    try:
        text = data.decode()
    except UnicodeDecodeError:
        stop(f"{p.name} is not a picture, PDF or text file.")
    return len(data), [{"text": f"Attached file {p.name}:\n{safe(text, p.name)}"}]


def ask(model, parts, key, wait):
    req = urllib.request.Request(f"{URL}/{model}:generateContent", json.dumps({"contents": [{"role": "user", "parts": parts}]}).encode(),
                                 {"Content-Type": "application/json", "x-goog-api-key": key})
    with urllib.request.urlopen(req, timeout=wait) as r:
        d = json.load(r)
    got = (d.get("candidates") or [{}])[0]
    text = "".join(p.get("text", "") for p in (got.get("content") or {}).get("parts") or () if not p.get("thought")).strip()
    if not text:
        raise ValueError(f"empty answer ({got.get('finishReason') or (d.get('promptFeedback') or {}).get('blockReason') or 'no reason given'})")
    return text + ("\n\n[The answer was cut off at its length limit.]" if got.get("finishReason") == "MAX_TOKENS" else "")


def main():
    a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    a.add_argument("--best", action="store_true")
    a.add_argument("--file", action="append", default=[])
    a = a.parse_args()
    key = KEY.read_text().strip() if KEY.is_file() else ""
    if not key:
        stop("no Gemini key is saved yet. Tell the user it goes in data/gemini-key of Claude Hub (README, \"Asking Gemini\"). Do not use a key from another project.")
    question = "" if sys.stdin.isatty() else sys.stdin.read().strip()
    if not question:
        stop("write the question on standard input.")
    size, parts = 0, [{"text": safe(question, "the question")}]
    for n, more in map(attach, a.file):
        size += n
        parts += more
    if size > MAX:
        stop("the attached files are too large together (limit 14 MB).")
    models = ((BEST,) if a.best else ()) + FREE
    end, problems = time.time() + WAIT, []
    for model in models:
        left = end - time.time()
        if left < 5:
            break
        try:
            answer = ask(model, parts, key, min(left, 60 if model == BEST else 40))
            note = f" ({models[0]} was not available: {problems[0].split(': ', 1)[1]})" if problems else ""
            print(f"Gemini's answer, from {model}{note}:\n\n{answer}")
            return
        except urllib.error.HTTPError as e:
            try:
                said = json.load(e)["error"]["message"].split("\n")[0].split(". ")[0][:200]
            except Exception:
                said = e.reason
            problems.append(f"{model}: {e.code} {said}".replace(key, "[key]"))
            if e.code in (400, 401) or (e.code == 403 and model != BEST):
                sys.exit("Gemini refused: " + problems[-1])
        except (OSError, ValueError) as e:
            problems.append(f"{model}: {e}")
    sys.exit("Gemini did not answer:\n" + "\n".join(problems))


main()
