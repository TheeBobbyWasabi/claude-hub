#!/bin/bash
# Restarts the hub when idle, then puts data/web-next live so page and server change together. $1: backup folder.
cd ~/claude-hub && data/restart-when-idle.sh "$1" && cp data/web-next/* web/ && ./publish.sh && rm -r data/web-next
