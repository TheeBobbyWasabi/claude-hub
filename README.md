# Claude Hub
One web page for every Claude Code chat on this machine: `http://<server>:8100` (password in `data/password`).

- `web/` the page. Colours are the variables at the top of `index.html`. Run `./publish.sh` after every change there, so open pages reload themselves.
- `hub.py` the server: runs chats, approvals, and `pick()`, which chooses the chat (`ROUTER` is its instructions).
- `store.py` reads `~/.claude/projects`. It never writes there.
- Restart after editing Python: `systemctl --user restart claude-hub` (this ends any reply in progress).
- Logs: `journalctl --user -u claude-hub`. Settings: `~/.config/systemd/user/claude-hub.service`.
- Change the password: edit `data/password`, then restart. That signs every device out.

## Combined chats
`data/combined.json` says which older chats sit inside which main chat; `data/combined/` has readable copies.
The original chats are untouched. Claude gets the summaries with the next message sent to the main chat from the hub.
Undo: open the older chat from the main one and press "Separate it again".
Combine more: `venv/bin/python combine.py <main chat id> <older chat id> ...`

## Images
Add with the Image button, paste, or drag and drop. The page shrinks big ones to 2000 px. Up to 8 per message.
Uploads are kept in `data/uploads/` (never cleaned up automatically) so Claude can also use them as files.

## Removing chats
Remove hides a chat (`data/removed.json`); it can be restored from "Removed chats". "Delete forever" there erases the
chat file, any older chats combined inside it, and its photos if no other chat mentions them. Chats in use are skipped.

## What each chat is waiting on
`status.py` has a small model read the end of a chat after each reply (terminal chats too, within about a minute of going quiet).
Results are in `data/status.json`. Its `PROMPT` decides what counts as done, waiting or optional. Model: `HUB_STATUS_MODEL` (default sonnet).

## 3D designs
Files Claude saves in `data/designs/<chat id>/` show up beside that chat and update as they change (`DESIGN_NOTE` in `hub.py` tells it to).
STL files are drawn; 3MF only if there are no STLs; STEP is download only. The view is `web/view3d.js`, using three.js in `web/three/`.
Claude designs with build123d: `tools/cad.sh script.py` (memory capped at 1.5 GB). "Delete forever" also deletes a chat's designs.

## Attaching files
The File button takes any file up to 95 MB. STL, STEP and 3MF go to `data/designs/<chat id>/`; STEP and 3MF are split into one STL per part
by `split3d.py`. Everything else goes to `data/files/<chat id>/`. "Delete forever" deletes both.
To update page and server together: put page files in `data/web-next/`, then run `data/go-live.sh <backup folder>` with `systemd-run --user`.

## Chats from the PC
Copies of the PC's chats (`data/from-pc.json` lists them). Claude is told their files and commands are on the PC and how to reach it
(`PC_NOTE` in `combine.py`). `pc_sync.py` looks for new and continued chats every 5 minutes (`claude-hub-pc.timer`), and never writes to the PC.
A chat is copied once it has been quiet for 90 seconds. Continued in both places: kept as two chats. Deleted here: stays deleted.
Folders matching `pc_skip` are left out. If the PC's address changes, change `pc` in `data/settings.json`.
Log: `journalctl --user -u claude-hub-pc`. Turn off: `systemctl --user disable --now claude-hub-pc.timer`.

## Terminal
Run on a command block (or Terminal on the home page) opens `web/term.js`; `terminal.py` runs one terminal per machine (`HOSTS`). They open to just the prompt: naming the shell in `HOSTS` skips the login message, and the PC's fastfetch greeting is emptied there only.
Commands are typed in, never run by themselves. Terminals keep going while the page is closed: 30 minutes for a resting HomeLab1 prompt,
otherwise 4 hours without output. Only signed-in pages from the hub's own addresses can connect (`ORIGINS`).
Claude marks the machine with ```` ```sh homelab1 ````, `homelab2` or `pc` (`NOTE` in `hub.py`).
The panel is on the left from 1000 px wide, at the bottom below that, and fills phones (`body.term` rules in `index.html`).
Restarting the hub ends open terminals, and `restart-when-idle.sh` waits while one is open.
End all closes every open terminal at once (`/api/terminals` lists them, `/api/terminals/end` ends them).

## Setting it up on another machine
Needs Linux with systemd, Python 3.10+ and Claude Code already signed in (`~/.local/bin/claude`).
1. Clone to `~/claude-hub`, then `mkdir -m 700 data`, `python3 -m venv venv` and `venv/bin/pip install -r requirements.txt`.
2. Optional: copy `settings.example.json` to `data/settings.json` and fill in your other machines. Leave out ones you don't have; their terminal buttons then do nothing.
3. Copy `systemd/claude-hub.service` to `~/.config/systemd/user/`, add the server's own address to `HUB_HOSTS`, and run `systemctl --user enable --now claude-hub`.
4. The password is made on first start, in `data/password`.

Anyone who can sign in can run commands on your machine. Keep it on your own network or behind a login such as Cloudflare Access.
The 3D design tools (`tools/cad.sh`) also need a Python environment with build123d in `tools/cad`.

## Backup to GitHub
`claude-hub-backup.timer` runs `backup.sh` every 10 minutes and pushes any change to the code. `backup.sh now` does it at once.
`data/` (chats, uploads, password, your addresses) is never uploaded, so it is not backed up by this.
`check_private.py` stops the push if a change contains private text; add your own words to `data/private-words`.
Log: `journalctl --user -u claude-hub-backup`.

## Side chats
The Side chat button, or `/btw question` in the message box, asks about a chat without adding to it, even while it is working. `side.py` sends each
question to a throwaway fork of the chat (never saved, all tools blocked by a hook) with the last 8 side answers. The page's copy of the
questions and answers is in `data/side/<chat id>.json` (last 40; Clear or "Delete forever" removes it). Up to 3 run at once.

## Quick chat
The Quick chat button on the home page (or `/btw` there) opens the same panel for one-off questions with no chat behind them. It has the
same access as a normal chat in Auto mode (files, commands, web, memory), but can't ask for approval, so anything needing it is refused. Kept in memory only: gone after a day without questions, on Clear, or when the hub restarts. Model: `HUB_QUICK_MODEL` (default sonnet).

## Token cost on the tiles
`costs.py` adds up the token counts in each chat file (helper agents and combined chats included, each reply once) at Anthropic's list prices
(`PRICES`, checked 2026-12-30). It is an estimate of API prices, not a bill: on a subscription nothing is charged per chat. Not counted: side and
quick chats, status checks, and the summaries made when a long chat is compacted. A model that isn't listed is priced like the newest of its kind.
The home page shows the sum for all chats, today and the last 7 days (`costs.overall`, sent with `/api/limits`). Deleting a chat for good takes its cost out of the sum.

## Plan limits
`limits.py` asks Claude Code for the plan's 5-hour and weekly use (the numbers behind `/usage`; costs no tokens), at most every 90 seconds and only
while a home page is open. Shown under the message box, with extra-usage spending if that is turned on.

## Installing as an app
`web/manifest.json` and the PNG icons let browsers install the hub, only from its https address.
The icons are inside the manifest as data, so nothing has to fetch them through Cloudflare Access. After changing an icon, rebuild them there. The manifest link needs `crossorigin="use-credentials"`,
or Cloudflare Access sends its login page instead. The page shows an Install button when the browser offers it; "Not now" hides it on that device.

## Send now
Works like Claude Code's terminal. A message sent while a chat is working goes to the running Claude (`Run.hand_over`), which reads it at its next step, in the same reply.
Send now (`/api/now`, or Ctrl+Enter, `Run.now`) makes Claude read everything that waits at once: a running command is moved to the background with the
`background_tasks` control request and carries on; if Claude is only writing, the reply is cut off and the messages go next. The SDK has no public method for that
request, so `_send_control_request` is used: check it after an SDK update.
A reply is over when every message is answered and no moved command is left (`Run.follow`); until then the chat counts as working, and Stop ends the command.
Claude Code files such messages as `queued_command` attachments; `store.as_user` makes them show like any other.
On a chat waiting for other chats, Send now starts it without waiting.

## Asking Gemini
Claude can ask Google's Gemini for a second opinion with `tools/ask_gemini.py`, when told to or when it is stuck (`NOTE` in `hub.py` says when and how).
The key goes in `data/gemini-key` (only readable by you). `gemini-3.8-flash` is the default and has a free tier; when it is overloaded, older free ones answer; `--best` tries `gemini-4-carbon`, which needs billing.
On the free tier Google may use what is sent to improve its products. The script refuses text that looks like a password or key, and files that usually hold them.

## Editing messages
The pencil beside a message opens it for editing (`/api/edit`). One Claude hasn't read yet is just reworded (`Run.reword`). For any other, the running reply is stopped and
Claude Code resumes the chat from just before it (`resume_session_at`), so Claude forgets everything after. The replaced lines stay in the chat file; `data/edits.json` lists
them and `store.parse` leaves them out. Editing the very first message moves the old file to `data/edited/` and starts the chat afresh under the same id.
If Claude never gets to read the edit (Stop, a failed start), `Run.undo` brings the old version back. Messages from before a long chat was summarized can't be edited.

## Tabs on the home page
Working on (a reply under way, open in a terminal, or used in the last 6 hours: `RECENT` in `web/app.js`), Waiting on you, Complete and All. A chat can be in more than one.
Searching looks through all of them. The page remembers the last tab on each device.

## Dark mode
The moon/sun button on the home page switches it; each device remembers its own choice (`web/theme.js`). Colors: the two `:root` lines at the top of `web/index.html`.
