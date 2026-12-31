#!/bin/bash
# Runs a build123d design script with a memory limit, so a heavy model can't slow down the rest of the server.
# Usage: cad.sh design.py [arguments]
exec systemd-run --user --scope -q -p MemoryMax=1500M -p MemorySwapMax=256M nice -n 10 "$(dirname "$(readlink -f "$0")")/cad/bin/python" "$@"
