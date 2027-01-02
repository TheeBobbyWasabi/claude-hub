'use strict';
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let chats = [], cur = null, older = [], start = 0, view = null, source = null, timer = null, loadNo = 0;

async function api(path, body) {
  const r = await fetch('/api/' + path, body === undefined ? {} :
    {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Hub': '1'}, body: JSON.stringify(body)});
  const d = await r.json().catch(() => ({error: 'The hub is not responding.'}));
  if (r.status === 401 && path !== 'login') showLogin();
  if (!r.ok) throw Object.assign(new Error(d.error || 'Something went wrong'), d);
  return d;
}
const say = t => { $('msg').textContent = t || ''; };

// ---- small, safe markdown: everything is escaped before any tag is added
function inline(s) {
  const keep = [];
  const put = h => '\u0001' + (keep.push(h) - 1) + '\u0002';
  s = s.replace(/[\u0001\u0002]/g, '').replace(/`([^`\n]+)`/g, (_, c) => put('<code>' + esc(c) + '</code>'));
  s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, t, u) => put(`<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(t)}</a>`));
  s = s.replace(/https?:\/\/[^\s<>()"'\u0001]+[^\s<>()"'.,;:!?\u0001*]/g, u => put(`<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(u)}</a>`));
  s = esc(s).replace(/\*\*([^*]+?)\*\*/g, '<strong>$1</strong>').replace(/(^|[\s(])\*([^*\s][^*]*?)\*(?=[\s).,;:!?]|$)/g, '$1<em>$2</em>');
  for (let i = 0; i < 3; i++) s = s.replace(/\u0001(\d+)\u0002/g, (_, n) => keep[n]);
  return s;
}
const MACHINES = {homelab1: 'HomeLab1', homelab2: 'homelab2', pc: 'PC'};
function md(src) {
  const L = src.replace(/\r/g, '').split('\n'), out = [];
  const cells = l => l.trim().replace(/^\||\|$/g, '').split('|').map(c => inline(c.trim()));
  let i = 0, m;
  while (i < L.length) {
    const l = L[i];
    if ((m = l.match(/^\s*(```+|~~~+)\s*(.*)/))) {
      const code = []; i++;
      while (i < L.length && !L[i].trim().startsWith(m[1])) code.push(L[i++]);
      i++;
      // ```sh homelab2 names the machine a command is for. Blocks in another language are not commands.
      const tags = m[2].toLowerCase().split(/\s+/).filter(Boolean), on = tags.find(t => MACHINES[t]);
      const run = code.length && (on || !tags.length || /^(sh|bash|shell|zsh|fish|console|terminal)$/.test(tags[0]));
      out.push('<div class="code"><div class="acts">' + (run ? `<button type="button" data-run="${on || ''}">Run${on ? ' on ' + MACHINES[on] : ''}</button>` : '') + '<button type="button" data-copy>Copy</button></div><pre><code>' + esc(code.join('\n')) + '</code></pre></div>');
    } else if ((m = l.match(/^(#{1,6})\s+(.*)/))) {
      const n = Math.min(4, m[1].length + 1); out.push(`<h${n}>${inline(m[2])}</h${n}>`); i++;
    } else if (l.includes('|') && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(L[i + 1] || '') && L[i + 1].includes('-')) {
      let t = '<tr>' + cells(l).map(c => `<th>${c}</th>`).join('') + '</tr>'; i += 2;
      while (i < L.length && L[i].includes('|')) t += '<tr>' + cells(L[i++]).map(c => `<td>${c}</td>`).join('') + '</tr>';
      out.push('<div class="tw"><table>' + t + '</table></div>');
    } else if (/^\s*([-*+]|\d+[.)])\s+/.test(l)) {
      const stack = []; let h = '';
      while (i < L.length) {
        if ((m = L[i].match(/^(\s*)([-*+]|\d+[.)])\s+(.*)/))) {
          const ind = m[1].length, num = parseInt(m[2]), tag = isNaN(num) ? 'ul' : 'ol';
          while (stack.length > 1 && ind < stack[stack.length - 1].ind) h += `</li></${stack.pop().tag}>`;
          const topL = stack[stack.length - 1];
          if (!topL || ind > topL.ind + 1) { h += tag === 'ol' ? `<ol start="${num}">` : '<ul>'; stack.push({ind, tag}); }
          else if (topL.tag !== tag && stack.length === 1) break;
          else h += '</li>';
          h += '<li>' + inline(m[3]);
        } else if (/^\s{2,}\S/.test(L[i]) && !/^\s*(```|~~~)/.test(L[i])) h += '<br>' + inline(L[i].trim());
        else if (!L[i].trim() && /^\s*([-*+]|\d+[.)])\s+/.test(L[i + 1] || '')) { /* blank line inside a list */ }
        else break;
        i++;
      }
      while (stack.length) h += `</li></${stack.pop().tag}>`;
      out.push(h);
    } else if (/^\s*([-*_])\s*(\1\s*){2,}$/.test(l)) { out.push('<hr>'); i++; }
    else if (!l.trim()) i++;
    else {
      const p = [l]; i++;
      while (i < L.length && L[i].trim() && !/^\s*(```|~~~|#{1,6}\s|([-*+]|\d+[.)])\s+)/.test(L[i]) && !(L[i].includes('|') && /^\s*\|?\s*:?-+/.test(L[i + 1] || ''))) p.push(L[i++]);
      out.push('<p>' + p.map(inline).join('<br>') + '</p>');
    }
  }
  return out.join('');
}

// ---- chat list
let binView = false, picking = false;
// Tabs over the chat list. A chat can be in two: one you used an hour ago that now waits on you is in both.
const RECENT = 6 * 36e5;  // "Working on": used in the last 6 hours
const TABS = {
  now: c => c.state !== 'idle' || c.needs_you || c.elsewhere || Date.now() - new Date(c.updated) < RECENT,
  wait: c => c.needs_you || (c.state === 'idle' && !!c.status && c.status.state !== 'done'),
  done: c => !c.needs_you && c.state === 'idle' && !!c.status && c.status.state === 'done',
  all: () => true};
const NONE = {now: 'Nothing from the last 6 hours. Older chats are under All.', wait: 'Nothing is waiting on you.', done: 'No finished chats yet.'};
let tab = TABS[localStorage.tab] ? localStorage.tab : 'now';
const searching = () => !!$('find').value.trim();
// Searching looks through every tab.
const inTab = c => binView || searching() || TABS[tab](c);
function drawTabs() {
  $('tabs').hidden = binView;
  const mine = chats.filter(c => !c.into && !c.removed);
  for (const b of $('tabs').children) {
    const t = b.dataset.tab, h = `${b._name = b._name || b.textContent}<small>${mine.filter(TABS[t]).length}</small>`;
    if (b._h !== h) b.innerHTML = b._h = h;
    b.setAttribute('aria-pressed', t === (searching() ? 'all' : tab));
  }
}
const picked = new Set();
function drawBar() {
  drawTabs();
  const gone = chats.filter(c => c.removed && !c.into).length;
  $('heading').textContent = binView ? 'Removed chats' : 'Your chats';
  $('selbtn').textContent = picking ? 'Cancel' : 'Select';
  $('selbar').hidden = !picking;
  $('selnum').textContent = picked.size + ' selected';
  $('selold').hidden = binView;
  $('act1').textContent = binView ? 'Restore' : 'Remove';
  $('act2').hidden = !binView;
  $('act1').disabled = $('act2').disabled = !picked.size;
  $('bin').hidden = !gone && !binView;
  $('bin').textContent = binView ? 'Back to your chats' : `Removed chats (${gone})`;
}
async function tidy(action, ids) {
  if (action === 'delete') {
    const extra = chats.filter(c => ids.includes(c.into)).length, n = ids.length;
    if (!confirm(`Permanently delete ${n === 1 ? 'this chat' : `these ${n} chats`}${extra ? `, plus ${extra} older ${extra === 1 ? 'chat' : 'chats'} combined inside` : ''}${chats.some(c => c.designs && (ids.includes(c.id) || ids.includes(c.into))) ? ', and the 3D designs made there' : ''}? This can't be undone.`)) return false;
  }
  say('');
  try {
    const r = await api('tidy', {action, chats: ids});
    picking = false; picked.clear();
    await loadList();
    if (r.skipped.length) say(`Left alone because it's in use: ${r.skipped.join(', ')}`);
    return !r.skipped.length;
  } catch (e) { say(e.message); return false; }
}
function ago(t) {
  const m = (Date.now() - new Date(t)) / 6e4;
  return m < 1 ? 'just now' : m < 60 ? Math.floor(m) + ' min ago' : m < 1440 ? Math.floor(m / 60) + ' h ago' :
    new Date(t).toLocaleDateString(undefined, {month: 'short', day: 'numeric'});
}
function drawList() {
  const words = $('find').value.toLowerCase().split(/\s+/).filter(Boolean);
  const rank = c => c.needs_you ? 0 : c.state !== 'idle' ? 1 : 2;
  let h = '';
  for (const c of [...chats].sort((a, b) => rank(a) - rank(b))) {
    if (c.into || !!c.removed !== binView || !inTab(c)) continue;
    const inside = chats.filter(x => x.into === c.id);
    const hay = [c, ...inside].flatMap(x => [x.title, x.first, x.cwd, ...x.recent, ...(x.status ? x.status.items.map(i => i.text) : [])]).join(' ').toLowerCase();
    if (!words.every(w => hay.includes(w))) continue;
    const s = c.status, open = s ? s.items.filter(i => !i.done) : [], face = c.needs_you || c.state !== 'idle' || !s ? '' : s.state === 'done' ? 'isdone' : 'iswait';
    const pill = !face ? '' : `<span class="pill ${face.slice(2)}">${face === 'isdone' ? '\u2713 All done' : s.state === 'waiting' ? 'Waiting on you' : 'Not finished'}</span>`;
    const words2 = face === 'iswait' && open.length ? `<p class="need">${esc(open[0].text)}${open.length > 1 ? ` <strong>+${open.length - 1} more</strong>` : ''}</p>` : `<p>${esc(face && s.line ? s.line : (c.recent[c.recent.length - 1] || '').slice(0, 160))}</p>`;
    const st = c.needs_you ? '<small class="ask">Needs your answer</small>' : c.state === 'working' ? '<small class="now">Working</small>' :
      c.state === 'waiting' ? '<small class="now">Waiting to start</small>' : `<small>${esc(ago(c.updated))}${c.elsewhere ? ', open in a terminal' : ''}${inside.length ? `, ${inside.length + 1} chats in one` : ''}${c.pc ? ', from your PC' : ''}${c.designs ? ', 3D design' : ''}</small>`;
    h += `<button class="tile${c.needs_you ? ' asks' : c.state !== 'idle' ? ' busy' : face ? ' ' + face : ''}" data-id="${esc(c.id)}"${picking ? ` aria-pressed="${picked.has(c.id)}"` : ''}><b>${esc(c.title)}</b>${pill}${words2}${st}${c.cost ? `<small class="cost">Tokens: about ${money(c.cost)}</small>` : ''}</button>`;
  }
  if ($('list')._h !== h) $('list').innerHTML = $('list')._h = h || `<p>${words.length ? 'No chats match.' : binView ? 'Nothing here.' : NONE[tab] || 'No chats yet.'}</p>`;
  drawBar();
}
// What the chat's tokens would cost at Anthropic's list prices (costs.py).
function money(d) {
  if (!d) return '$0';
  if (d < .01) return 'under 1\u00a2';
  return '$' + d.toLocaleString('en-US', d < 100 ? {minimumFractionDigits: 2, maximumFractionDigits: 2} : {maximumFractionDigits: 0});
}
// Plan limits on the home page (limits.py). Looked up only while the home page is showing.
async function loadLimits() {
  if (cur || document.hidden) return;
  let d; try { d = await api('limits'); } catch (e) { return; }
  const when = t => { const x = new Date(t), soon = x - Date.now() < 864e5; return x.toLocaleString(undefined, soon ? {hour: 'numeric', minute: '2-digit'} : {weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'}); };
  const cash = n => n.toLocaleString(undefined, {style: 'currency', currency: d.extra.currency});
  const notes = [];
  if (d.extra) notes.push(`Extra usage is on: ${cash(d.extra.spent)} spent${d.extra.limit === null ? ', no spending limit' : ` of ${cash(d.extra.limit)}`}.`);
  if (d.age > 600) notes.push(`Checked ${Math.round(d.age / 60)} min ago.`);
  const t = d.tokens, sums = t ? `<div class="sums"><p><b>Tokens, all chats: about ${money(t.total)}</b><span>Today ${money(t.today)}, last 7 days ${money(t.week)}</span></p></div>` : '';
  $('limits').hidden = !d.limits.length && !sums;
  $('limits').innerHTML = d.limits.map(l => { const n = Math.round(l.percent);
    return `<div${n >= 90 ? ' class="high"' : ''}><p><b>${esc(l.name)}: ${n}% used</b>${l.resets ? `<span>Resets ${esc(when(l.resets))}</span>` : ''}</p><div class="bar"><i style="width:${Math.min(100, Math.max(0, n))}%"></i></div></div>`; }).join('') + sums + (notes.length ? `<small>${esc(notes.join(' '))}</small>` : '');
}
async function loadList() { chats = await api('chats'); drawList(); }

// ---- one chat
function toolHtml(t) {
  return `<details data-k="${esc(t.id)}"${t.error ? ' class="err"' : ''}><summary>${esc(t.name)}${t.detail ? ': ' + esc(t.detail) : ''}</summary><pre>${esc(t.input)}</pre>${t.result ? `<pre>${esc(t.result)}</pre>` : ''}</details>`;
}
// Your messages can be edited: Claude starts over from there (POST /api/edit). One it hasn't read yet is just reworded.
let editing = null;  // {id, old, text}
const PEN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13 7l4 4"/></svg>';
function withPen(id, html, text, after) {
  if (!id) return html;
  if (!editing || editing.id !== id) return `<div class="row"><button class="pen" data-edit="${esc(id)}" aria-label="Edit this message">${PEN}</button>${html}</div>`;
  const note = id.startsWith('job-') ? "Claude hasn't read this yet." : `Claude starts over from here${after ? `, and ${after === 1 ? 'your later message' : `your ${after} later messages`} and the replies go away` : ''}. Files it already changed stay changed.`;
  return `<form class="editing" data-editform><textarea rows="2" aria-label="Edit message"></textarea><p>${note}</p><div class="btns"><button type="button" data-unedit>Cancel</button><button class="main">Save</button></div></form>`;
}
function growEdit(t) { t.style.height = 'auto'; t.style.height = t.scrollHeight + 'px'; }
function startEdit(id) {
  const all = [...older, ...view.items], i = all.find(x => x.id === id || x.job === id), q = view.queued_ids.indexOf(id);
  const text = i ? i.text : q >= 0 ? view.queued_text[q] : null; if (text === null) return;
  editing = {id, old: text, text}; draw();
  const t = document.querySelector('.editing textarea'); if (t) { t.focus(); t.setSelectionRange(t.value.length, t.value.length); }
}
async function saveEdit(f) {
  const e = editing, text = e.text.trim();
  if (text === e.old.trim()) { editing = null; return draw(); }
  const b = f.querySelector('.main'); f.querySelectorAll('button,textarea').forEach(x => { x.disabled = true; }); b.textContent = 'Saving\u2026'; say('');
  e.saving = true;
  try {
    await api('edit', {chat: cur, id: e.id, text, mode: $('mode').value});
    if (editing === e) editing = null;
    await load(); $('scroll').scrollTop = $('scroll').scrollHeight; loadList();
  } catch (x) {
    say(x.message); e.saving = false;
    f.querySelectorAll('button,textarea').forEach(y => { y.disabled = false; }); b.textContent = 'Save';
    load().catch(() => {});
  }
}
function youHtml(i) {
  if (!(i.images || []).length) return `<div class="you">${esc(i.text)}</div>`;
  return `<div class="you"><div class="pics">${i.images.map((u, n) => `<a href="/api/${esc(u)}" target="_blank" rel="noopener"><img src="/api/${esc(u)}" alt="Attached image ${n + 1}"></a>`).join('')}</div><span>${esc(i.text)}</span></div>`;
}
function askHtml(a) {
  if (a.questions) return `<form class="box" data-ask="${a.id}">` + a.questions.map((q, n) =>
    `<p><strong>${esc(q.question)}</strong></p>` + q.options.map(o =>
      `<label><input type="${q.multiSelect ? 'checkbox' : 'radio'}" name="q${n}" value="${esc(o.label)}"> ${esc(o.label)}<br><small>${esc(o.description || '')}</small></label>`).join('') +
    `<input type="text" name="o${n}" placeholder="Or type your own answer" aria-label="Your own answer">`).join('') +
    '<div class="btns"><button class="main" value="yes">Answer</button><button value="no">Skip</button></div></form>';
  return `<form class="box" data-ask="${a.id}"><p><strong>${esc(a.title)}</strong></p>${a.unchecked ? '<p>The automatic safety check did not run on this one.</p>' : ''}${a.reason ? `<p>${esc(a.reason)}</p>` : ''}<pre>${esc(a.input)}</pre><div class="btns"><button class="main" value="yes">Allow once</button><button value="no">Don't allow</button></div></form>`;
}
function drawNeeds() {
  const s = view && !view.into && !view.removed && view.state === 'idle' ? view.status : null, box = $('needs');
  box.hidden = !s;
  if (!s) return;
  const done = s.state === 'done', checking = s.checking ? ' <small>Updating\u2026</small>' : '';
  box.className = done ? 'done' : 'wait';
  const extra = s.optional.length ? `<details data-k="opt"><summary>${s.optional.length} optional ${s.optional.length === 1 ? 'idea' : 'ideas'}</summary><ul>${s.optional.map(t => `<li>${esc(t)}</li>`).join('')}</ul></details>` : '';
  // One line until opened. Opening or closing it is remembered on this device, for every chat.
  const wide = localStorage.needsOpen === '1', left = s.items.filter(i => !i.done), more = left.length > 1 ? ` (${left.length})` : '';
  const head = `<button type="button" id="fold" aria-expanded="${wide}"><strong>${done ? '\u2713 All done' : s.state === 'waiting' ? 'Waiting on you' : 'Not finished yet'}${more}${checking}</strong><span>${wide ? '' : esc(!done && left.length ? left[0].text : s.line || '')}</span><i aria-hidden="true"></i></button>`;
  const h = !wide ? head : `<div>${head}` +
    (done && s.line ? `<p>${esc(s.line)}</p>` : '') +
    s.items.map((i, n) => `<label><input type="checkbox" data-need="${n}"${i.done ? ' checked' : ''}><span>${esc(i.text)}</span></label>`).join('') +
    (s.items.length > 2 ? `<button type="button" id="allneeds">Show ${s.items.length - 2} more</button>` : '') +
    (!done && !s.items.length ? `<p>${esc(s.line)}</p>` : '') + extra + '</div>';
  if (box._h === h) return;
  const open = !!box.querySelector('details[open]');
  box.innerHTML = box._h = h;
  if (open && box.querySelector('details')) box.querySelector('details').open = true;
}
function draw() {
  const sc = $('scroll'), atEnd = sc.scrollHeight - sc.scrollTop - sc.clientHeight < 80;
  drawNeeds();
  const parts = [];
  if (view) {
    if (view.removed) parts.push(['removed', '<div class="box">You removed this chat. It stays here until you delete it.<div class="btns"><button class="main" data-tidy="restore">Restore</button><button data-tidy="delete">Delete forever</button></div></div>']);
    if (view.into) parts.push(['into', `<div class="box">This older chat is combined into another one, which knows what happened here.<div class="btns"><button class="main" data-open="${esc(view.into)}">Open the combined chat</button><button data-sep="${esc(cur)}">Separate it again</button></div></div>`]);
    if (view.parts.length) parts.push(['parts', `<details data-k="parts"><summary>${view.parts.length} older ${view.parts.length === 1 ? 'chat' : 'chats'} combined into this one</summary><div class="btns">${view.parts.map(p => `<button data-open="${esc(p.id)}">${esc(p.title)}</button>`).join('')}</div></details>`]);
    if (start > 0) parts.push(['more', '<div class="note"><button data-more>Show earlier messages</button></div>']);
    let group = [];
    const flush = () => {
      if (!group.length) return;
      const bad = group.filter(t => t.error).length, lastT = group[group.length - 1];
      parts.push(['g' + group[0].id, `<details data-k="g${esc(group[0].id)}"><summary>${group.length === 1 ? '1 step' : group.length + ' steps'}${bad ? `, ${bad} with an error` : ''}: ${esc(lastT.name)} ${esc(lastT.detail)}</summary>${group.map(toolHtml).join('')}</details>`]);
      group = [];
    };
    const all = [...older, ...view.items], can = !view.into && !view.removed && !view.elsewhere;
    const since = all.reduce((n, i, at) => i.kind === 'note' ? at : n, -1), yours = all.filter(i => i.kind === 'you');
    const penOf = i => !can ? '' : i.job || (i.id !== 'pending' && all.indexOf(i) > since ? i.id : '');
    if (editing && !editing.saving && !yours.some(i => penOf(i) === editing.id) && !view.queued_ids.includes(editing.id)) {
      // Claude read it while you were typing: carry on with the same message where it is now.
      const now = yours.filter(i => i.text.trim() === editing.old.trim() && penOf(i)).pop();
      if (now) editing.id = penOf(now);
    }
    for (const i of all) {
      if (i.kind === 'tool') { group.push(i); continue; }
      flush();
      parts.push([i.id, i.kind === 'you' ? withPen(penOf(i), youHtml(i), i.text, yours.length - 1 - yours.indexOf(i)) : i.kind === 'note' ? `<div class="note">${esc(i.text)}</div>` : `<div class="md">${md(i.text)}</div>`]);
    }
    flush();
    if (view.live) parts.push(['live', `<div class="md">${md(view.live)}</div>`]);
    for (const a of view.asks) parts.push(['a' + a.id, askHtml(a)]);
    if (view.error) parts.push(['error', `<div class="box" role="alert"><p><strong>This message didn't finish.</strong></p>${esc(view.error)}</div>`]);
    if (view.state !== 'idle' && !view.asks.length) parts.push(['state', `<div class="note">${view.state === 'working' ? (view.background ? 'A command is still running in the background. Claude carries on when it ends.' : 'Working…') : 'Waiting for another chat to finish…<div><button data-now>Send now</button></div>'}</div>`]);
    view.queued.forEach((q, n) => parts.push(['q' + (view.queued_ids[n] || n), withPen(can && view.queued_ids[n], `<div class="you queued">${esc(q)}</div>`, q, 0)]));
    if (view.queued.length && view.state === 'working') parts.push(['hold', '<div class="hold"><span>Claude reads this at its next step</span><button data-now>Send now</button></div>']);
  }
  // Only touch what changed, so open sections and half-filled answers survive.
  const log = $('log'), have = new Map([...log.children].map(e => [e.dataset.key, e]));
  let at = log.firstElementChild;
  for (const [k, h] of parts) {
    let e = have.get(k);
    if (!e) { e = document.createElement('div'); e.dataset.key = k; }
    have.delete(k);
    if (e._h !== h) {
      const open = new Set([...e.querySelectorAll('details[open]')].map(x => x.dataset.k));
      e.innerHTML = e._h = h;
      e.querySelectorAll('details').forEach(x => { x.open = open.has(x.dataset.k); });
      const t = e.querySelector('.editing textarea');
      if (t) { t.value = editing.text; setTimeout(() => growEdit(t)); t.oninput = () => { editing.text = t.value; growEdit(t); }; }
      if (k[0] === 'y') e.className = '';
    }
    e.style.display = 'grid';
    e.style.minWidth = 0;
    if (e === at) at = at.nextElementSibling; else log.insertBefore(e, at);
  }
  have.forEach(e => e.remove());
  if (atEnd) sc.scrollTop = sc.scrollHeight;
  $('title').textContent = view ? view.title : 'Loading…';
  $('where').textContent = cur && view ? view.cwd + (view.elsewhere ? ' (open in a terminal)' : '') : '';
  $('compose').hidden = !!(cur && view && (view.into || view.removed));
  $('remove').hidden = !view || !!view.into || !!view.removed;
  $('rename').hidden = !cur; $('stop').hidden = !(cur && view && view.state !== 'idle');
  $('fresh').hidden = !!cur;
  $('sidebtn').hidden = !view || !!view.into || !!view.removed; fitSide();
  $('text').placeholder = cur ? 'Reply in this chat' : 'Ask Claude';
}
async function load(first) {
  if (!cur) return;
  const id = cur, no = ++loadNo;
  const d = await api('chat/' + id);
  if (id !== cur || no !== loadNo) return;
  if (view && d.edits !== view.edits) { older = []; first = first || 'edit'; }  // what an edit replaced is gone
  if (first) start = d.start;
  else if (view && d.start > view.start) {
    // The window moved on; keep what was already on screen above it.
    const ids = new Set([...d.items, ...older].map(i => i.id));
    older = older.concat(view.items.filter(i => !ids.has(i.id) && i.id !== 'pending'));
  }
  const ids = new Set(d.items.map(i => i.id));
  older = older.filter(i => !ids.has(i.id));
  view = d; draw(); draw3();
  if (first === true) $('scroll').scrollTop = $('scroll').scrollHeight;
}
function show(id, push = true) {
  cur = id; editing = null; older = []; view = null; start = 0; loadNo++;
  $('home').hidden = !!id; $('main').hidden = !id;
  (id ? $('foot') : $('homeslot')).append($('sendbox')); hidePick(); say('');
  if (push) history.pushState(null, '', id ? '#' + id : '#');
  delete $('needs').dataset.all;
  $('log').innerHTML = ''; draw(); draw3(); drawList(); openSide(false);
  if (id) load(true).catch(e => say(e.message)); else loadLimits();
}

// ---- 3D view: shows the files Claude saves for this chat, and follows along as they change
let v3 = null, loading3 = null, shown3 = null, off = new Set(), bad3 = [];
const wants3 = () => localStorage.view3d !== 'off';
// A print file repeats parts in print position, so it is only drawn when there is nothing else.
function parts3() {
  const all = (view && view.models) || [], stl = all.filter(f => /\.stl$/i.test(f.name));
  return stl.length ? stl : all.filter(f => /\.3mf$/i.test(f.name));
}
const url3 = f => `/api/chat/${cur}/model/${encodeURIComponent(f.name)}?v=${f.v}`;
async function draw3() {
  const all = (view && view.models) || [], open = !!all.length && wants3(), parts = parts3();
  $('show3d').hidden = !all.length; $('show3d').textContent = open ? 'Hide 3D' : '3D view';
  if (!open) full3(false);
  $('model').hidden = !open;
  if (shown3 !== cur) { shown3 = cur; off = new Set(); bad3 = []; $('mfiles').open = false; if (v3) v3.clear(); }
  if (!open) return;
  const files = all.map(f => `<a href="${esc(url3(f))}" download="${esc(f.name)}">${esc(f.name)} (${f.size < 1e6 ? Math.ceil(f.size / 1e3) + ' KB' : (f.size / 1e6).toFixed(1) + ' MB'})</a>`).join('');
  const list = $('mfiles').lastElementChild; if (list._h !== files) list.innerHTML = list._h = files;
  const id = cur;
  try {
    loading3 = loading3 || import('/view3d.js').then(m => { v3 = m.create($('mview'), b => { bad3 = b; }); });
    await loading3;
  } catch (e) { loading3 = null; $('minfo').textContent = "This browser couldn't open the 3D view. You can still download the files."; return; }
  if (id !== cur) return;
  const chips = parts.length < 2 ? '' : parts.map((f, i) => `<button data-part="${esc(f.name)}" aria-pressed="${!off.has(f.name)}"><i style="background:${v3.color(i)}"></i>${esc(f.name.replace(/\.\w+$/, '').replace(/_/g, ' '))}</button>`).join('');
  if ($('mparts')._h !== chips) $('mparts').innerHTML = $('mparts')._h = chips;
  $('mparts').hidden = !chips;
  await v3.set(parts.map(f => ({name: f.name, v: f.v, url: url3(f), shown: !off.has(f.name)})));
  if (id !== cur) return;
  const s = v3.size();
  $('minfo').innerHTML = (s ? `<b>${s.map(n => n.toFixed(1)).join(' \u00d7 ')} mm</b>, updated ${esc(ago(1000 * Math.max(...parts.map(f => f.at))))}` : parts.length ? 'No parts shown.' : 'Nothing to preview yet. The files can be downloaded.') +
    (bad3.length ? ` Couldn't show ${esc(bad3.join(', '))}.` : '');
}
function full3(on) {
  $('model').classList.toggle('full', on); $('mfull').setAttribute('aria-pressed', on);
  $('mfull').textContent = on ? 'Back to chat' : 'Full screen';
}
$('show3d').onclick = () => { localStorage.view3d = wants3() ? 'off' : 'on'; draw3(); };
$('mfull').onclick = () => full3(!$('model').classList.contains('full'));
$('mbar').addEventListener('click', e => { if (e.target.dataset.look && v3) v3.look(e.target.dataset.look); });
$('mparts').onclick = e => {
  const b = e.target.closest('[data-part]'); if (!b) return;
  const n = b.dataset.part; if (!off.delete(n)) off.add(n);
  draw3().then(() => { const x = $('mparts').querySelector(`[data-part="${CSS.escape(n)}"]`); if (x) x.focus(); });
};
$('msend').onclick = async () => {
  if (!v3) return;
  const b = await v3.picture(); full3(false);
  await addImages([new File([b], '3d-view.png', {type: 'image/png'})]);
  $('text').focus();
};

// ---- images
const MOST = 8, BIG = 3.6e6;
let shots = [];
function drawShots() {
  $('shots').hidden = !shots.length;
  $('shots').replaceChildren(...shots.map(s => {
    const d = document.createElement('div'); d.className = 'shot' + (s.name ? '' : ' busy') + (s.doc ? ' doc' : '');
    if (s.url) { const i = new Image(); i.src = s.url; i.alt = 'Image to send'; d.append(i); } else if (s.doc) d.append(s.name ? s.doc : `Uploading ${s.doc}\u2026`); else d.append('Loading');
    const b = document.createElement('button'); b.type = 'button'; b.textContent = '\u00d7'; b.setAttribute('aria-label', 'Remove ' + (s.doc || 'image'));
    b.onclick = () => { shots = shots.filter(x => x !== s); hidePick(); drawShots(); };
    d.append(b); return d;
  }));
}
const asUrl = blob => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(blob); });
async function shrink(file) {
  let pic;
  try {
    pic = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; asUrl(file).then(u => { i.src = u; }, no); });
  } catch (e) { throw new Error(`This browser can't open ${file.name || 'that image'}.`); }
  const k = Math.min(1, 2000 / Math.max(pic.naturalWidth, pic.naturalHeight));
  if (k === 1 && file.size <= BIG && /^image\/(png|jpeg|webp|gif)$/.test(file.type)) return file;
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(pic.naturalWidth * k)); c.height = Math.max(1, Math.round(pic.naturalHeight * k));
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(pic, 0, 0, c.width, c.height);
  for (const q of [.92, .75, .5]) {
    const b = await new Promise(ok => c.toBlob(ok, 'image/jpeg', q));
    if (b && b.size <= BIG) return b;
  }
  throw new Error('That image is too large.');
}
async function addImages(files) {
  hidePick(); say('');
  for (const f of files) {
    if (f.type && !f.type.startsWith('image/')) { say('Only images can be added.'); continue; }
    if (shots.filter(s => !s.doc).length >= MOST) { say(`You can add up to ${MOST} images to a message.`); break; }
    const s = {name: '', url: ''}; shots.push(s); drawShots();
    try {
      const b = await shrink(f);
      s.url = await asUrl(b); drawShots();
      const r = await fetch('/api/upload', {method: 'POST', headers: {'X-Hub': '1', 'Content-Type': 'application/octet-stream'}, body: b});
      const d = await r.json().catch(() => ({error: 'The hub is not responding.'}));
      if (r.status === 401) showLogin();
      if (!r.ok) throw new Error(d.error);
      s.name = d.name;
    } catch (e) { shots = shots.filter(x => x !== s); say(e.message || 'That image could not be added.'); }
    drawShots();
  }
}
async function addFiles(files) {
  hidePick(); say('');
  const pics = files.filter(f => f.type.startsWith('image/')); if (pics.length) addImages(pics);
  for (const f of files.filter(f => !pics.includes(f))) {
    if (shots.filter(s => s.doc).length >= 20) { say('You can add up to 20 files to a message.'); break; }
    if (f.size > 95e6) { say(`${f.name} is too large (95 MB at most).`); continue; }
    const s = {name: '', doc: f.name}; shots.push(s); drawShots();
    try {
      const r = await fetch('/api/file?name=' + encodeURIComponent(f.name), {method: 'POST', headers: {'X-Hub': '1', 'Content-Type': 'application/octet-stream'}, body: f});
      const d = await r.json().catch(() => ({error: 'The hub is not responding.'}));
      if (r.status === 401) showLogin();
      if (!r.ok) throw new Error(d.error);
      s.name = d.name;
    } catch (e) { shots = shots.filter(x => x !== s); say(e.message || 'That file could not be added.'); }
    drawShots();
  }
}
const ready = () => { if (shots.every(s => s.name)) return true; say('An attachment is still loading.'); return false; };
const names = () => shots.filter(s => !s.doc).map(s => s.name), docs = () => shots.filter(s => s.doc).map(s => s.name);

// ---- sending
let pending = null, tick = null;
function hidePick() { clearInterval(tick); pending = null; $('pick').hidden = true; }
async function deliver(text, chat, title, copy, urgent) {
  if (!ready()) return;
  const images = names(), files = docs();
  hidePick(); say('');
  try {
    const r = await api('send', {text, images, files, chat, title, copy, mode: $('mode').value, now: urgent});
    if ($('text').value.trim() === text) { $('text').value = ''; grow(); }
    shots = shots.filter(s => !images.includes(s.name) && !files.includes(s.name)); drawShots();
    if (r.chat !== cur) show(r.chat); else await load();
    $('scroll').scrollTop = $('scroll').scrollHeight;
    loadList();
  } catch (e) {
    if (!e.elsewhere) return say(e.message);
    pending = {text, chat, title};
    $('pick').innerHTML = `<div>This chat is open in a terminal, so sending here could mix up the two. Close it there first, or continue in a copy.</div><div class="btns"><button data-do="copy" class="main">Continue in a copy</button><button data-do="cancel">Cancel</button></div>`;
    $('pick').hidden = false;
  }
}
function choose(p, why) {
  clearInterval(tick);
  const ids = new Set(), list = [];
  for (const c of [p.chat, ...p.options, ...(p.options.length || p.chat ? [] : chats.filter(c => !c.into && !c.removed).slice(0, 4))]) if (c && !ids.has(c.id)) { ids.add(c.id); list.push(c); }
  $('pick').innerHTML = `<div>${esc(why)}</div><div class="btns">${list.map(c => `<button data-to="${esc(c.id)}">${esc(c.title)}</button>`).join('')}<button data-do="new">New chat</button><button data-do="cancel">Cancel</button></div><div class="note">Or open any chat and send it there.</div>`;
  $('pick').hidden = false;
}
async function sendNow() {
  try { await api('now', {chat: cur}); } catch (x) { say(x.message); }
  return load().catch(() => {});
}
// urgent: like Send now, for this message and any that still wait.
async function submit(urgent) {
  const text = $('text').value.trim();
  if (urgent && cur && !text && !shots.length && view && view.queued.length) return sendNow();
  if (!(text || shots.length) || $('send').disabled || !ready()) return;
  const btw = /^\/btw(?:\s+([\s\S]*))?$/i.exec(text);
  if (btw) {
    if (shots.length) return say(`A ${cur ? 'side' : 'quick'} chat can't take images or files.`);
    openSide(true);
    if (!btw[1] || await askSide(btw[1].trim())) { $('text').value = ''; grow(); }
    return;
  }
  if (cur) return deliver(text, cur, undefined, undefined, urgent);
  hidePick(); say('');
  $('send').disabled = true;
  $('pick').innerHTML = '<div>Finding the right chat…</div>'; $('pick').hidden = false;
  try {
    const p = await api('route', {text, images: names(), files: docs()});
    if (cur) return hidePick();
    pending = {text, title: p.title, p};
    if (!p.sure) return choose(p, 'Where should this go?');
    let left = 4;
    const label = p.chat ? 'Continuing: ' + p.chat.title : 'New chat: ' + p.title;
    $('pick').innerHTML = `<div><strong>${esc(label)}</strong> <span id="left"></span></div><div class="btns"><button data-do="go" class="main">Send now</button><button data-do="change">Change</button></div>`;
    const step = () => { if (left-- <= 0) deliver(text, p.chat && p.chat.id, p.title); else $('left').textContent = `sending in ${left + 1}`; };
    step(); tick = setInterval(step, 1000);
  } catch (e) {
    pending = {text, title: ''};
    choose({chat: null, options: []}, e.message);
  } finally { $('send').disabled = false; }
}
$('pick').onclick = e => {
  const b = e.target.closest('button'); if (!b || !pending) return;
  const {text, title, p, chat} = pending;
  if (b.dataset.to) deliver(text, b.dataset.to);
  else if (b.dataset.do === 'new') deliver(text, null, title);
  else if (b.dataset.do === 'go') deliver(text, p.chat && p.chat.id, title);
  else if (b.dataset.do === 'change') choose(p, 'Where should this go?');
  else if (b.dataset.do === 'copy') deliver(text, chat, title, true);
  else hidePick();
};

// ---- controls
const grow = () => { const t = $('text'); t.style.height = 'auto'; t.style.height = t.scrollHeight + 'px'; };
// Enter sends, Shift+Enter adds a line. Phone keyboards may report Enter as a key, as a "line break" edit, or only
// as text that ends in a new line, so all three are handled. They can also claim Shift is held (auto-capitals);
// only a real keyboard names the physical key in e.code, so Shift counts only then.
let shifted = false, before = '';
const lines = s => s.split('\n').length;
$('text').onkeydown = e => {
  shifted = e.shiftKey && (!!e.code || !matchMedia('(pointer:coarse)').matches);
  if (e.key === 'Enter' && !shifted && !e.isComposing) { e.preventDefault(); submit(e.ctrlKey || e.metaKey); }
};
$('text').addEventListener('beforeinput', e => {
  before = $('text').value;
  if (!shifted && e.cancelable && (/^insert(LineBreak|Paragraph)$/.test(e.inputType) || (e.inputType === 'insertText' && e.data === '\n'))) { e.preventDefault(); submit(); }
});
$('text').oninput = e => {
  const t = $('text'), at = t.selectionStart;
  const typed = !/^(insertFrom|delete|history)/.test(e.inputType || 'insertFrom');
  if (typed && !shifted && t.value[at - 1] === '\n' && lines(t.value) === lines(before) + 1) {
    t.value = t.value.slice(0, at - 1) + t.value.slice(at); t.setSelectionRange(at - 1, at - 1);
    before = t.value; grow();
    return submit();
  }
  before = t.value; grow(); if (tick) hidePick();
};
$('compose').onsubmit = e => { e.preventDefault(); submit(); };
$('list').onclick = e => { const b = e.target.closest('[data-id]'); if (!b) return;
  const id = b.dataset.id;
  if (!picking) return show(id);
  if (!picked.delete(id)) picked.add(id);
  drawList();
  $('list').querySelector(`[data-id="${id}"]`).focus();
};
$('tabs').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  tab = localStorage.tab = b.dataset.tab; $('find').value = ''; picked.clear(); drawList();
};
$('selbtn').onclick = () => { picking = !picking; picked.clear(); drawList(); };
$('selold').onclick = () => {
  const old = Date.now() - 14 * 864e5;
  for (const c of chats) if (inTab(c) && !c.into && !c.removed && !c.elsewhere && c.state === 'idle' && new Date(c.updated) < old) picked.add(c.id);
  drawList();
};
$('act1').onclick = () => tidy(binView ? 'restore' : 'remove', [...picked]);
$('act2').onclick = () => tidy('delete', [...picked]);
$('bin').onclick = () => { binView = !binView; picking = false; picked.clear(); drawList(); $('findrow').scrollIntoView(); };
$('remove').onclick = async () => { if (await tidy('remove', [cur])) show(null); };
$('back').onclick = () => show(null);
$('fresh').onclick = () => { const t = $('text').value.trim(); if (t || shots.length) deliver(t, null, ''); else $('text').focus(); };
$('image').onclick = () => $('file').click();
$('addfile').onclick = () => $('anyfile').click();
$('anyfile').onchange = () => { const f = [...$('anyfile').files]; $('anyfile').value = ''; addFiles(f); };
$('file').onchange = () => { const f = [...$('file').files]; $('file').value = ''; addImages(f); };
document.addEventListener('paste', e => {
  const d = e.clipboardData;
  let f = d ? [...d.files] : [];
  if (d && !f.length) f = [...d.items].filter(i => i.kind === 'file').map(i => i.getAsFile()).filter(Boolean);
  f = f.filter(x => x.type.startsWith('image/'));
  if (f.length && !$('app').hidden) { e.preventDefault(); addImages(f); }
});
for (const t of ['dragover', 'dragleave', 'drop']) document.addEventListener(t, e => {
  if (!e.dataTransfer || ![...e.dataTransfer.types].includes('Files')) return;
  e.preventDefault(); $('compose').classList.toggle('drop', t === 'dragover');
  if (t === 'drop' && !$('app').hidden) addFiles([...e.dataTransfer.files]);
});
$('find').oninput = drawList;
$('stop').onclick = () => api('stop', {chat: cur}).catch(e => say(e.message));
$('rename').onclick = async () => {
  const t = prompt('Chat name', view ? view.title : '');
  if (t && t.trim()) try { await api('rename', {chat: cur, title: t}); await load(); await loadList(); } catch (e) { say(e.message); }
};
$('mode').value = localStorage.mode === 'ask' ? 'ask' : 'auto';
$('mode').onchange = () => { localStorage.mode = $('mode').value; };
async function copy(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch (e) { /* not a secure address: use the older way */ }
  const t = document.createElement('textarea');
  t.value = text; t.readOnly = true; t.style.cssText = 'position:fixed;top:0;opacity:0';
  document.body.append(t); t.select(); t.setSelectionRange(0, text.length);
  let ok = false;
  try { ok = document.execCommand('copy'); } catch (e) { /* reported below */ }
  t.remove();
  return ok;
}
// ---- terminal
let termJs = null;
async function terminal(host, cmd) {
  try {
    termJs = termJs || import('/term.js');
    (await termJs).open(host || (view && view.pc ? 'pc' : localStorage.termHost) || 'homelab1', cmd);
  } catch (e) { termJs = null; say("The terminal couldn't be opened. Refresh the page and try again."); }
}
$('termbtn').onclick = () => terminal(localStorage.termHost);
$('tadd').onclick = async () => {
  const m = await termJs, t = m.text(); if (!t) return;
  const old = $('text').value.trimEnd();
  $('text').value = (old ? old + '\n\n' : '') + '```\n' + t + '\n```\n';
  if (innerWidth <= 700 || innerHeight <= 620) m.hide();
  grow(); $('text').focus();
};
// Copy and Run on a command block. Says whether the click was one of those.
async function codeClick(e) {
  if ('run' in e.target.dataset) {
    let c = e.target.closest('.code').querySelector('code').textContent;
    if (/^\s*\$ /.test(c)) c = c.split('\n').filter(l => /^\s*\$ /.test(l)).map(l => l.replace(/^\s*\$ /, '')).join('\n');
    terminal(e.target.dataset.run, c);
    return true;
  }
  if ('copy' in e.target.dataset) {
    const b = e.target, ok = await copy(b.closest('.code').querySelector('code').textContent);
    b.textContent = ok ? 'Copied' : "Couldn't copy"; b.setAttribute('aria-live', 'polite');
    clearTimeout(b._t); b._t = setTimeout(() => { b.textContent = 'Copy'; }, 2000);
    return true;
  }
  return false;
}
$('log').addEventListener('keydown', e => {
  if (!e.target.closest('.editing')) return;
  if (e.key === 'Escape') { editing = null; draw(); }
  else if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.target.tagName === 'TEXTAREA' && (e.ctrlKey || e.metaKey || !matchMedia('(pointer:coarse)').matches)) { e.preventDefault(); e.target.form.requestSubmit(); }
});
$('log').onclick = async e => {
  const pen = e.target.closest('[data-edit]');
  if (pen) return startEdit(pen.dataset.edit);
  if ('unedit' in e.target.dataset) { editing = null; return draw(); }
  if ('now' in e.target.dataset) {
    e.target.disabled = true;
    return sendNow();
  }
  if ('run' in e.target.dataset || 'copy' in e.target.dataset) return codeClick(e);
  const act = e.target.dataset.tidy;
  if (act) { if (await tidy(act, [cur])) { if (act === 'delete') { binView = false; show(null); } else await load().catch(x => say(x.message)); } return; }
  if (e.target.dataset.open) return show(e.target.dataset.open);
  if (e.target.dataset.sep) {
    try { await api('separate', {chat: cur}); await load(); await loadList(); } catch (x) { say(x.message); }
    return;
  }
  if (!('more' in e.target.dataset)) return;
  const id = cur, sc = $('scroll'), h = sc.scrollHeight;
  e.target.disabled = true;
  try {
    const d = await api(`chat/${id}?before=${start}`);
    if (id !== cur) return;
    older = d.items.concat(older); start = d.start; draw();
    sc.scrollTop += sc.scrollHeight - h;
  } catch (x) { say(x.message); }
};
$('needs').onclick = e => {
  if (e.target.id === 'allneeds') $('needs').dataset.all = '1';
  if (e.target.closest('#fold')) { localStorage.needsOpen = localStorage.needsOpen === '1' ? '0' : '1'; drawNeeds(); $('fold').focus(); }
};
$('needs').onchange = async e => {
  const i = view.status.items[e.target.dataset.need]; if (!i) return;
  try { await api('tick', {chat: cur, text: i.text, done: e.target.checked}); } catch (x) { say(x.message); }
};
$('log').onsubmit = async e => {
  e.preventDefault();
  if ('editform' in e.target.dataset) return saveEdit(e.target);
  const f = e.target, a = view.asks.find(x => x.id === f.dataset.ask); if (!a) return;
  const allow = !!e.submitter && e.submitter.value === 'yes', answers = {}, fd = new FormData(f);
  if (allow && a.questions) for (const [n, q] of a.questions.entries()) {
    const v = [...fd.getAll('q' + n), fd.get('o' + n).trim()].filter(Boolean);
    if (!v.length) return say('Answer each question first.');
    answers[q.question] = v.join(', ');
  }
  say('');
  try { await api('answer', {chat: cur, id: a.id, allow, answers}); } catch (x) { say(x.message); }
};
// ---- side chat, like /btw in the terminal: questions about this chat that never become part of it.
// On the home page the same panel is the quick chat, for one-off questions that aren't kept.
const HINT = $('shint').textContent, sideId = () => cur || 'quick';
let side = {items: [], now: null}, sideNo = 0;
// Beside the chat when there is room for both, otherwise over it.
function fitSide() {
  const over = cur ? $('body').clientWidth < ($('model').hidden ? 900 : 1500) : $('app').clientWidth < 1000;
  $('side').classList.toggle('over', over); $('app').classList.toggle('quick', !cur && !over && !$('side').hidden);
}
new ResizeObserver(fitSide).observe($('app'));new ResizeObserver(fitSide).observe($('body'));
function drawSide() {
  const sc = $('sscroll'), atEnd = sc.scrollHeight - sc.scrollTop - sc.clientHeight < 60;
  const parts = side.items.map(i => `<div class="you">${esc(i.q)}</div>${i.a ? `<div class="md">${md(i.a)}</div><button class="add" data-add="${esc(i.id)}">${cur ? 'Add to chat' : 'Continue as a chat'}</button>` : ''}${i.error ? `<div class="box">${esc(i.error)}</div>` : ''}`);
  if (side.now) parts.push(`<div class="you">${esc(side.now.q)}</div>${side.now.live ? `<div class="md">${md(side.now.live)}</div>` : '<div class="note">Thinking\u2026</div>'}`);
  const log = $('slog');
  parts.forEach((h, n) => {
    let e = log.children[n];
    if (!e) { e = document.createElement('div'); e.style.cssText = 'display:grid;grid-template-columns:minmax(0,1fr);gap:8px;min-width:0'; log.append(e); }
    if (e._h !== h) e.innerHTML = e._h = h;
  });
  while (log.children.length > parts.length) log.lastElementChild.remove();
  $('shint').hidden = !!parts.length; $('sclear').hidden = !side.items.length || !!side.now;
  $('sstop').hidden = !side.now; $('ssend').hidden = !!side.now;
  if (atEnd) sc.scrollTop = sc.scrollHeight;
}
async function loadSide() {
  const id = sideId(), no = ++sideNo;
  const d = await api('side/' + id);
  if (id === sideId() && no === sideNo && !$('side').hidden) { side = d; drawSide(); }
}
function openSide(on) {
  if ($('side').hidden === !on && on) return;
  $('side').hidden = !on; $('smsg').textContent = '';
  for (const b of ['sidebtn', 'quickbtn']) $(b).setAttribute('aria-expanded', on && (b === 'sidebtn') === !!cur);
  (cur ? $('body') : $('app')).append($('side')); fitSide();
  $('sname').textContent = cur ? 'Side chat' : 'Quick chat'; $('side').setAttribute('aria-label', $('sname').textContent);
  $('stext').placeholder = cur ? 'Ask on the side' : 'Ask a quick question'; $('stext').setAttribute('aria-label', cur ? 'Side question' : 'Quick question');
  $('shint').textContent = cur ? HINT : "For one-off questions that don't need their own chat. Claude has the same access as in a normal chat: your files, servers, notes and the web. It can't ask for approval here, so for bigger jobs use Continue as a chat. This is cleared after a day without questions, or when the hub restarts.";
  if (!on) { $('stext').value = ''; side = {items: [], now: null}; sideNo++; drawSide(); return; }
  loadSide().then(() => { $('sscroll').scrollTop = 1e9; }).catch(e => { $('smsg').textContent = e.message; });
}
async function askSide(text) {
  if (!text) return false;
  $('smsg').textContent = '';
  try {
    await api('side', {chat: sideId(), text});
    await loadSide(); $('sscroll').scrollTop = 1e9;
    return true;
  } catch (e) { $('smsg').textContent = e.message; return false; }
}
const growSide = () => { const t = $('stext'); t.style.height = 'auto'; t.style.height = t.scrollHeight + 2 + 'px'; };
let sideSending = false;
async function submitSide() {
  const t = $('stext').value.trim(); if (!t || sideSending) return;
  sideSending = true;
  try { if (await askSide(t) && $('stext').value.trim() === t) { $('stext').value = ''; growSide(); } } finally { sideSending = false; }
}
$('sidebtn').onclick = () => { openSide($('side').hidden); if (!$('side').hidden) $('stext').focus(); };
// Text already typed in the big box goes along, like the New chat button does.
$('quickbtn').onclick = async () => {
  const t = $('text').value.trim();
  if (!t && !$('side').hidden) return openSide(false);
  if (t && shots.length) return say("A quick chat can't take images or files.");
  hidePick(); say(''); openSide(true); $('stext').focus();
  if (t && await askSide(t.replace(/^\/btw\s*/i, '')) && $('text').value.trim() === t) { $('text').value = ''; grow(); }
};
$('sclose').onclick = () => { openSide(false); $(cur ? 'sidebtn' : 'quickbtn').focus(); };
$('side').onkeydown = e => { if (e.key === 'Escape') $('sclose').click(); };
$('sform').onsubmit = e => { e.preventDefault(); submitSide(); };
$('sstop').onclick = () => api('side/stop', {chat: sideId()}).catch(e => { $('smsg').textContent = e.message; });
$('sclear').onclick = async () => { try { await api('side/clear', {chat: sideId()}); await loadSide(); } catch (e) { $('smsg').textContent = e.message; } };
// Enter asks, Shift+Enter adds a line; see the main message box for why phones need the second and third way.
let sideShift = false, sideBefore = '';
$('stext').onkeydown = e => {
  sideShift = e.shiftKey && (!!e.code || !matchMedia('(pointer:coarse)').matches);
  if (e.key === 'Enter' && !sideShift && !e.isComposing) { e.preventDefault(); submitSide(); }
};
$('stext').addEventListener('beforeinput', e => {
  sideBefore = $('stext').value;
  if (!sideShift && e.cancelable && (/^insert(LineBreak|Paragraph)$/.test(e.inputType) || (e.inputType === 'insertText' && e.data === '\n'))) { e.preventDefault(); submitSide(); }
});
$('stext').oninput = e => {
  const t = $('stext'), at = t.selectionStart, typed = !/^(insertFrom|delete|history)/.test(e.inputType || 'insertFrom');
  if (typed && !sideShift && t.value[at - 1] === '\n' && lines(t.value) === lines(sideBefore) + 1) { t.value = t.value.slice(0, at - 1) + t.value.slice(at); submitSide(); }
  sideBefore = t.value; growSide();
};
$('slog').onclick = async e => {
  if (await codeClick(e)) return;
  const i = side.items.find(x => x.id === e.target.dataset.add); if (!i) return;
  const old = $('text').value.trimEnd();
  // A chat already knows its own story, so it gets one answer; a new one gets the quick chat up to here.
  const said = (cur ? [i] : side.items.slice(0, side.items.indexOf(i) + 1).filter(x => x.a)).map(x => `Q: ${x.q}\nA: ${x.a}`).join('\n\n');
  $('text').value = (old ? old + '\n\n' : '') + `From a ${cur ? 'side' : 'quick'} chat:\n${said}\n\n`;
  if ($('side').classList.contains('over')) openSide(false);
  grow(); $('text').focus(); $('text').scrollTop = 1e9;
};
addEventListener('popstate', () => show(location.hash.slice(1) || null, false));

// ---- installing as an app: browsers offer this only on the https address, and not once it is installed
let offer = null;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); offer = e; $('getapp').hidden = !!localStorage.noApp; });
addEventListener('appinstalled', () => { offer = null; $('getapp').hidden = true; });
$('install').onclick = () => { if (offer) offer.prompt(); offer = null; $('getapp').hidden = true; };
$('noapp').onclick = () => { localStorage.noApp = '1'; $('getapp').hidden = true; };

// ---- start
function showLogin() { $('term').hidden = true; document.body.classList.remove('term'); $('app').hidden = true; $('login').hidden = false; if (source) source.close(); source = null; }
$('login').onsubmit = async e => {
  e.preventDefault();
  try { await api('login', {password: $('pw').value}); $('pw').value = ''; $('pwmsg').textContent = ''; begin(); }
  catch (x) { $('pwmsg').textContent = x.message; }
};
function soon() {
  if (timer) return;
  timer = setTimeout(() => { timer = null; loadList().catch(() => {}); load().catch(() => {}); }, 300);
}
async function begin() {
  try { chats = await api('chats'); } catch (e) { if ($('login').hidden) { $('app').hidden = false; say(e.message); setTimeout(begin, 4000); } return; }
  $('login').hidden = true; $('app').hidden = false; say('');
  if (source) source.close();
  source = new EventSource('/api/events');
  source.onopen = () => { soon(); freshen(); if (!$('side').hidden) loadSide().catch(() => {}); };
  source.onmessage = m => {
    const e = JSON.parse(m.data);
    if (e.kind === 'live') { if (e.chat === cur && view) { view.live = e.text; draw(); } }
    else if (e.kind === 'side') {
      if (e.chat !== sideId() || $('side').hidden) return;
      if (e.text && side.now) { side.now.live = e.text; drawSide(); } else loadSide().catch(() => {});
    } else if (e.chat === cur) soon();
    else loadList().catch(() => {});
  };
  show(location.hash.slice(1) || null, false);
}
// A page left open would keep running old code after an update, so reload it once nothing is being typed.
// Compares the build number this page was made with to the one being served (cloudflare can drop version headers).
const buildOf = d => { const m = d.querySelector('meta[name=build]'); return m && m.content; };
async function freshen() {
  try {
    const r = await fetch('/', {cache: 'no-store'});
    const v = r.ok && !r.redirected ? buildOf(new DOMParser().parseFromString(await r.text(), 'text/html')) : null;
    if (v && v !== buildOf(document) && !$('text').value && $('side').hidden && !shots.length && !pending && !editing && $('term').hidden) location.reload();
  } catch (e) { /* the hub is restarting; the next check will do */ }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && source) { soon(); freshen(); loadLimits(); } });
setInterval(() => { if (!document.hidden && source) { loadList().catch(() => {}); freshen(); loadLimits(); } }, 60000);
begin();
