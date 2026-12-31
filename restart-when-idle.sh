#!/bin/bash
# Restarts the hub once it has been idle for 6 seconds. $1: folder with the previous hub.py and combine.py, used if it fails to start.
quiet=0
while [ $quiet -lt 3 ]; do
  sleep 2
  busy=0
  for c in $(pgrep -P "$(systemctl --user show -p MainPID --value claude-hub)"); do
    # A HomeLab1 terminal at an empty prompt (a login shell with nothing running in it) does not count.
    if [ "$(tr '\0' ' ' 2>/dev/null </proc/$c/cmdline)" = "/bin/bash -l " ] && ! pgrep -P "$c" >/dev/null; then continue; fi
    busy=1
  done
  if [ $busy = 1 ]; then quiet=0; else quiet=$((quiet+1)); fi
done
systemctl --user restart claude-hub
for i in 1 2 3 4 5 6 7 8 9 10; do
  sleep 1
  [ "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8100/api/chats)" = 401 ] && { echo "restarted fine"; exit 0; }
done
echo "did not start; restoring"; cp "$1/hub.py" "$1/combine.py" "$HOME/claude-hub/"; systemctl --user restart claude-hub; exit 1
