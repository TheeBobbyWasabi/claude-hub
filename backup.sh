#!/bin/bash
# Commits and pushes changes to GitHub. Run by claude-hub-backup.timer. Stops if a change contains something private.
cd "$(dirname "$(readlink -f "$0")")" || exit 1
[ "$1" != now ] && [ -n "$(find . \( -path ./data -o -path ./venv -o -path ./tools -o -path ./.git -o -name __pycache__ \) -prune -o -type f -mmin -3 -print -quit)" ] && exit 0  # still being edited
git add -A || exit 1
if ! git diff --cached --quiet; then
  if ! python3 check_private.py; then
    git reset -q; echo "NOT backed up: take the private text out of the files above first"; exit 1
  fi
  git commit -qm "Update $(git diff --cached --name-only | head -4 | paste -sd ' ')" || exit 1
fi
[ "$(git rev-parse HEAD)" = "$(git rev-parse -q --verify '@{u}')" ] || git push -q
