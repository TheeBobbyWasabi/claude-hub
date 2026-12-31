// The terminal panel. A command from a chat is typed in for you, but only Enter runs it.
import {Terminal} from './xterm/xterm.js';
import {FitAddon} from './xterm/fit.js';

const $ = id => document.getElementById(id);
export const NAMES = {homelab1: 'HomeLab1', homelab2: 'homelab2', pc: 'PC'};
const touch = matchMedia('(pointer:coarse)').matches;
let term = null, fit = null, ws = null, host = null, quiet = false, waiting = null, tries = 0, again = null;
const info = t => { $('tinfo').textContent = t || ''; };
const send = d => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(d)); };
const type = s => send({in: s});

function make() {
  term = new Terminal({fontSize: touch ? 13 : 14, fontFamily: 'ui-monospace,"JetBrains Mono","DejaVu Sans Mono",Menlo,Consolas,monospace', scrollback: 5000, cursorBlink: true,
    theme: {background: '#1e1512', foreground: '#fff8f0', cursor: '#d9a662', selectionBackground: '#6e4e46', black: '#261b17', red: '#d97756', green: '#a8b87a', yellow: '#d9a662', blue: '#8fb0c2', magenta: '#c79bb0', cyan: '#8fbfb0', white: '#e6d8c8', brightBlack: '#9a8272', brightRed: '#e8937a', brightGreen: '#bccb90', brightYellow: '#e8c07e', brightBlue: '#a9c6d6', brightMagenta: '#d9b3c5', brightCyan: '#a9d3c6', brightWhite: '#fff8f0'}});
  fit = new FitAddon(); term.loadAddon(fit); term.open($('tview'));
  term.onData(d => { if (!quiet) type(d); });  // while old output is replayed, the terminal must not answer it again
  term.onResize(s => send({size: [s.cols, s.rows]}));
  term.onWriteParsed(secret);
  new ResizeObserver(() => { if (!$('term').hidden && $('tview').clientWidth) fit.fit(); }).observe($('tview'));
}
// sudo and ssh ask for passwords: hide what is typed in the box below then.
function secret() {
  const b = term.buffer.active, l = b.getLine(b.baseY + b.cursorY), s = l ? l.translateToString(true) : '';
  const yes = /(password|passphrase|passcode)[^:]*:\s*$/i.test(s), was = $('tin').type === 'password';
  if (yes === was) return;
  $('tin').type = yes ? 'password' : 'text'; $('tin').placeholder = yes ? 'Password' : 'Type here';
  info(yes && location.protocol === 'http:' ? "This address isn't encrypted. To type a password safely, open the hub at its https address." : '');
}
function connect() {
  clearTimeout(again);
  if (ws) { ws.onclose = null; ws.close(); }
  term.reset(); quiet = true; fit.fit();
  const mine = ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/terminal/${host}?cols=${term.cols}&rows=${term.rows}`);
  ws.binaryType = 'arraybuffer';
  let old = 0;
  if (!waiting) info('Connecting\u2026');
  ws.onmessage = m => {
    if (typeof m.data === 'string') { old = JSON.parse(m.data).before; tries = 0; if (!waiting) info(''); if (!old) quiet = false; }
    else if (old) { old = 0; term.write(new Uint8Array(m.data), () => { if (ws === mine) quiet = false; }); }
    else term.write(new Uint8Array(m.data));
  };
  ws.onclose = e => {
    if (ws !== mine) return;
    ws = null;
    if (e.code === 4000) { waiting = null; info('This terminal has ended. Tap a machine to start a new one.'); }
    else if (e.code === 4001) info('This terminal was opened on another device. Tap the machine to bring it back here.');
    else if ($('term').hidden) { /* reconnects when shown */ }
    else if (tries++ < 8) { info('Connection lost. Trying again\u2026'); again = setTimeout(connect, 1500); }
    else info("Can't reach the hub. Tap a machine to try again.");
  };
}
// Types the command once the shell shows a prompt. Shells announce that by turning "bracketed paste" on, which also
// keeps a command of several lines from starting before you press Enter.
async function place() {
  const job = waiting; if (!job) return;
  const name = NAMES[host];
  info(`Opening ${name}\u2026`);
  for (let i = 0, ok = 0; i < 120 && waiting === job; i++) {
    await new Promise(r => setTimeout(r, 100));
    ok = ws && ws.readyState === 1 && !quiet && term.modes.bracketedPasteMode ? ok + 1 : 0;
    if (ok < 3) continue;
    waiting = null;
    type('\x15\x1b[200~' + job + '\x1b[201~');  // clears anything half typed first
    info(`Ready on ${name}. Check the command, then press Enter to run it.`);
    if (!touch) term.focus();
    return;
  }
  if (waiting === job) { waiting = null; info(`${name} isn't at a prompt, so the command wasn't typed. Finish what's running, then tap Run again.`); }
}
export function open(h, cmd) {
  const was = !$('term').hidden;
  $('term').hidden = false; document.body.classList.add('term');
  if (!term) make();
  // Control characters in a command could press keys by themselves, so they are dropped.
  waiting = cmd ? cmd.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '').replace(/^\n+|\s+$/g, '') : waiting;
  if (h !== host || !ws || ws.readyState > 1) { host = h; tries = 0; connect(); } else if (!was) fit.fit();
  localStorage.termHost = host;
  for (const b of $('thosts').children) b.setAttribute('aria-pressed', b.dataset.host === host);
  if (waiting) place(); else if (!touch) term.focus();
}
export function hide() { waiting = null; $('term').hidden = true; document.body.classList.remove('term'); }
// The selection, or else the end of what is on screen, as text for the message box.
export function text() {
  const pick = term.getSelection().trim(); if (pick) return pick;
  const b = term.buffer.active, out = []; let part = '';
  for (let i = 0; i < b.length; i++) {
    const l = b.getLine(i), next = b.getLine(i + 1);
    part += l.translateToString(!(next && next.isWrapped));
    if (!(next && next.isWrapped)) { out.push(part); part = ''; }
  }
  return out.join('\n').trimEnd().split('\n').slice(-60).join('\n').trim();
}
$('thosts').onclick = e => { const h = e.target.dataset.host; if (h) open(h); };
$('thide').onclick = hide;
$('tend').onclick = () => { if (ws && confirm(`Close the terminal on ${NAMES[host]}? Anything running in it stops.`)) send({end: true}); };
// Terminals keep running on every machine they were opened on, also while this panel is hidden.
$('tendall').onclick = async () => {
  try {
    const r = await fetch('/api/terminals'); if (!r.ok) throw 0;
    const on = (await r.json()).map(h => NAMES[h] || h);
    if (!on.length) return info('No terminals are open.');
    if (!confirm(`End ${on.length > 1 ? 'all terminals' : 'the only open terminal'} (${on.join(', ')})? Anything running in ${on.length > 1 ? 'them' : 'it'} stops.`)) return;
    if (!(await fetch('/api/terminals/end', {method: 'POST', headers: {'X-Hub': '1'}})).ok) throw 0;
    hide();
  } catch (e) { info("The terminals couldn't be ended. Refresh the page and try again."); }
};
const KEYS = {esc: '\x1b', tab: '\t', up: '\x1b[A', down: '\x1b[B', stop: '\x03', enter: '\r'};
$('tkeys').onclick = e => {
  let k = KEYS[e.target.dataset.key]; if (!k) return;
  if (term.modes.applicationCursorKeysMode && k.length === 3) k = k.replace('[', 'O');
  type(k); term.scrollToBottom();
};
$('tform').onsubmit = e => { e.preventDefault(); const i = $('tin'); type(i.value + '\r'); i.value = ''; term.scrollToBottom(); if (!waiting && i.type !== 'password') info(''); };
