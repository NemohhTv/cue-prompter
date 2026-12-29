const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)], ed = $('#ed');
const el = (t, p = {}, ...c) => { const e = Object.assign(document.createElement(t), p); e.append(...c); return e; };
let S, D, st = {}, list = [], cur = null, tab = 'all', panel = 'controls', dirty = false, words = 0, pos = 0;

// ---------- cleaning pasted and saved text down to plain, safe formatting
const INLINE = { B: 'b', STRONG: 'b', I: 'i', EM: 'i', U: 'u' };
function clean(html) {
  const src = new DOMParser().parseFromString(html, 'text/html').body, out = document.createDocumentFragment(); let block = null, ul = null;
  const open = tag => { if (tag === 'li') { ul ??= out.appendChild(document.createElement('ul')); block = ul.appendChild(document.createElement('li')); } else { ul = null; block = out.appendChild(document.createElement(tag)); } };
  const walk = (n, m) => {
    if (n.nodeType === 3) {
      const t = n.data.replace(/\s+/g, ' '); if (!t.trim() && !block) return; if (!block) open('p');
      let e = document.createTextNode(t); for (const k of ['u', 'i', 'b']) if (m[k]) { const w = document.createElement(k); w.append(e); e = w; } block.append(e); return;
    }
    if (n.nodeType !== 1 || /^(SCRIPT|STYLE|TEMPLATE|HEAD|IFRAME|OBJECT|SVG|IMG)$/i.test(n.tagName)) return;
    if (n.tagName === 'BR') { if (block) block.append(document.createElement('br')); return; }
    const m2 = { ...m }, w = n.style?.fontWeight; if (INLINE[n.tagName]) m2[INLINE[n.tagName]] = true;
    if (w) m2.b = w === 'bold' || +w >= 600; if (n.style?.fontStyle) m2.i = n.style.fontStyle === 'italic'; if (/underline/.test(n.style?.textDecoration || '')) m2.u = true;
    const h = /^H[1-6]$/.test(n.tagName), li = n.tagName === 'LI', b = h || li || /^(P|DIV|SECTION|ARTICLE|BLOCKQUOTE|PRE|TR|UL|OL|TABLE)$/.test(n.tagName);
    if (b) { if (h) { m2.b = false; open('h2'); } else if (li) open('li'); else if (n.tagName === 'P' && n.closest('li')) { if (!block) open('li'); } else block = null; }
    n.childNodes.forEach(c => walk(c, m2)); if (b && !(n.tagName === 'P' && n.closest('li'))) { block = null; if (n.tagName === 'UL' || n.tagName === 'OL') ul = null; }
  };
  src.childNodes.forEach(n => walk(n, {}));
  out.querySelectorAll('p,h2,li').forEach(b => { if (!b.textContent.trim()) b.remove(); });
  return out;
}
// Headlines often arrive as ordinary lines: bold, or In Title Case. Turn those into section titles, which nobody reads out.
const SMALL = new Set('a an the and or but nor so of to in on at for from by with as is are was be it its it\'s vs into over your you my our their his her this that'.split(' '));
function looksLikeTitle(text, bold) {
  const t = text.trim(), w = t.split(/\s+/); if (!t || w.length > 14 || /[.,;…]["'”’)]*$/.test(t) || t[0] === '[') return false;
  if (bold) return true;
  const big = w.filter(x => /[\p{L}\d]/u.test(x)), main = big.filter(x => !SMALL.has(x.toLowerCase())), caps = main.filter(x => /^[^\p{L}\d]*[\p{Lu}\d]/u.test(x));
  return big.length > 0 && /^[^\p{L}\d]*[\p{Lu}\d]/u.test(big[0]) && main.length > 0 && caps.length / main.length >= .8 && !(w.length === 1 && /[!?]$/.test(t));
}
function markTitles(box) {
  const isBold = nodes => nodes.some(n => n.textContent.trim()) && nodes.every(n => !n.textContent.trim() || n.nodeName === 'B'), ps = [...box.querySelectorAll('p')];
  const mostlyBold = ps.filter(p => isBold([...p.childNodes])).length > ps.length / 2;                       // a script that is all bold says nothing
  const title = nodes => { const h = document.createElement('h2'); h.textContent = nodes.map(n => n.textContent).join('').replace(/\s+/g, ' ').trim(); return h; };
  for (const p of ps) {
    const kids = [...p.childNodes], br = kids.findIndex(n => n.nodeName === 'BR'), first = br < 0 ? kids : kids.slice(0, br), rest = br < 0 ? [] : kids.slice(br + 1);
    const text = first.map(n => n.textContent).join(''), more = rest.some(n => n.textContent.trim());
    if (!(more || p.nextElementSibling) || !looksLikeTitle(text, !mostlyBold && isBold(first))) continue;
    p.before(title(first)); if (more) { first.forEach(n => n.remove()); kids[br].remove(); } else p.remove();
  }
  return box;
}
const esc = t => t.replace(/&/g, '&amp;').replace(/</g, '&lt;');
function fromText(t) {                                      // plain text or simple Markdown
  return t.split(/\r?\n/).map(l => l.trim()).filter(l => l && !/^[-=_*]{3,}$/.test(l)).map(l => {
    const beat = l.match(/^\[\d+:\d\d(?:\s*[-–]\s*\d+:\d\d)?\]\s*(.*)$/);           // [0:00] HOOK is a label; a full sentence after the time is read out
    if (beat) { const b = beat[1].replace(/\*\*/g, '').trim(), label = b && b.split(/\s+/).length <= 6 && (b === b.toUpperCase() || !/[.!?…]$/.test(b)); return label || !b ? `<h2>${esc(l.replace(/\*\*/g, ''))}</h2>` : `<p>${esc(l)}</p>`; }
    const h = l.match(/^#{1,6}\s+(.*)/), li = l.match(/^[-*•]\s+(.*)/), x = esc((h || li || [0, l])[1]).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
    return h ? `<h2>${x.replace(/<\/?b>/g, '')}</h2>` : li ? `<ul><li>${x}</li></ul>` : `<p>${x}</p>`;
  }).join('');
}
// ---------- the words the prompter shows and the voice engine follows
function extract() {
  const blocks = [], all = []; let block, word, cueDepth = 0;
  const end = () => { word = null; }, start = type => { end(); cueDepth = 0; blocks.push(block = { type, words: [] }); };
  const add = (ch, m) => {
    if (!block) start('p');
    if (/\s/.test(ch)) return end();
    if (!word) { word = { t: '', i: all.length, k: block.type === 'heading' ? 'heading' : cueDepth || ch === '[' ? 'cue' : undefined, ...m }; if (block.br) { word.br = true; block.br = false; } all.push(word); block.words.push(word); }
    word.t += ch; if (ch === '[') cueDepth++; if (ch === ']') cueDepth = Math.max(0, cueDepth - 1);
  };
  const walk = (n, m) => {
    if (n.nodeType === 3) { for (const ch of n.data) add(ch, m); return; }
    if (n.nodeType !== 1) return; if (n.tagName === 'BR') { end(); if (block?.words.length) block.br = true; return; }
    const type = /^H\d$/.test(n.tagName) ? 'heading' : n.tagName === 'LI' ? 'li' : /^(P|DIV)$/.test(n.tagName) ? 'p' : null;
    if (type) start(type); const k = INLINE[n.tagName], m2 = k ? { ...m, [k === 'i' ? 'it' : k]: true } : m;
    n.childNodes.forEach(c => walk(c, m2)); if (type) { end(); block = null; }
  };
  ed.childNodes.forEach(n => walk(n, {}));
  return { blocks: blocks.filter(b => b.words.length), words: all.map(w => ({ t: w.t, k: w.k })) };
}
// ---------- library
const when = t => { const m = (Date.now() - t) / 6e4; return m < 1 ? 'just now' : m < 60 ? `${m | 0} min ago` : m < 1440 ? `${m / 60 | 0} h ago` : new Date(t).toLocaleDateString(); };
function drawList() {
  if (tab === 'link') return drawRemote();
  const q = $('#q').value.trim().toLowerCase(), k = S.sort;
  let l = list.filter(s => (tab === 'all' || s.fav) && (!q || (s.title + ' ' + (s.folder || '') + ' ' + s.preview).toLowerCase().includes(q)));
  l.sort((a, b) => k === 'name' ? a.title.localeCompare(b.title, undefined, { numeric: true }) : k === 'folder' ? (a.folder || '\uffff').localeCompare(b.folder || '\uffff') || b.modified - a.modified : a[k] - b[k]); if (S.order === 'desc' && (k === 'modified' || k === 'created')) l.reverse(); else if (S.order === 'desc') l.reverse();
  $('#list').replaceChildren(...l.map(s => { const b = el('button', { className: s.id === cur?.id ? 'on' : '', onclick: () => openScript(s.id) }, el('b', { textContent: (s.fav ? '★ ' : '') + (s.title || 'Untitled script') }), el('small', { className: s.unread || newer.has(s.id) ? 'new' : '', textContent: (newer.has(s.id) ? 'Newer version · ' : s.unread ? 'New · ' : '') + (s.folder ? s.folder + ' · ' : '') + when(k === 'created' ? s.created : s.modified) })); return b; }));
  if (!l.length) $('#list').append(el('p', { textContent: q ? 'No scripts match.' : tab === 'fav' ? 'Star a script to keep it here.' : 'No scripts yet.' }));
  $('#folders').replaceChildren(...[...new Set(list.map(s => s.folder).filter(Boolean))].map(f => el('option', { value: f })));
}
// ---------- scripts from a connected service: they are added to the library and never replace what is open
const lk = () => st.link || {};
const sum = html => { let h = 5381; for (const c of new DOMParser().parseFromString(html, 'text/html').body.textContent.replace(/\s+/g, '')) h = (h * 33 ^ c.codePointAt(0)) >>> 0; return h; };   // tells whether a script was edited here
const imported = text => { const box = el('div'); box.append(clean(fromText(text))); return markTitles(box).innerHTML; };
const keep = (x, id, extra) => { const now = Date.now(), s = { id, title: x.title, html: imported(x.text), folder: '', fav: false, created: now, modified: now, src: { topic: x.topic, format: x.format, at: x.at, host: lk().host }, ...extra }; s.src.sum = sum(s.html); cue.save(s); const row = { ...s, preview: x.text.slice(0, 4000) }; delete row.html; list.push(row); return s; };
cue.on('link-items', m => {
  const saved = [], fresh = []; for (const x of m.items) { const id = 'in-' + x.id; try { if (!list.some(s => s.id === id)) { keep(x, id, { unread: true }); fresh.push({ id, title: x.title }); } saved.push(x.id); } catch { } }
  cue.send('link-saved', m.id, saved); if (!fresh.length) return; drawList();
  const last = fresh.at(-1); notice(fresh.length > 1 ? `${fresh.length} new scripts from ${m.service}` : `New from ${m.service}: ${last.title || 'Untitled script'}`, 'Open', () => openScript(last.id), 'Not now');
});
let remote = null, remoteErr = '', syncing = null, lastSync = 0; const newer = new Map();   // local id -> version in the service that needs a decision
const twin = r => list.filter(s => s.src?.topic && s.src.host === lk().host && s.src.topic === r.topic && s.src.format === r.format).sort((a, b) => b.src.at - a.src.at)[0];
// Fetches the list, then brings local copies up to date. Text edited here, or being read right now, is never replaced without asking.
function sync() {
  if (!lk().on) return Promise.resolve(); lastSync = Date.now();
  return syncing ??= (async () => {
    drawSort(); const r = await cue.call('link', 'list');
    if (r.error) { remoteErr = r.error; remote ??= []; } else { remoteErr = ''; remote = r.ok.scripts; const gone = new Set(r.ok.archived); for (const s of list.filter(s => gone.has(s.src?.topic) && s.src.host === lk().host && s.id !== cur?.id)) await clearArchived(s).catch(() => { }); for (const x of remote) { const s = twin(x); if (s && x.at > s.src.at && newer.get(s.id)?.at !== x.at) await pull(s, x).catch(() => { }); } }
  })().finally(() => { syncing = null; drawSort(); drawList(); });
}
const editedHere = s => s.src.sum === undefined ? s.modified !== s.created : sum(s.html) !== s.src.sum;
// Archived in the service: the copy here goes to the Recycle Bin, unless it was edited in Cue or is open
async function clearArchived(row) { const s = await cue.call('script-read', row.id); if (editedHere(s) || row.id === cur?.id) return; await cue.call('script-trash', row.id); drop(row.id); }
const drop = id => { newer.delete(id); list = list.filter(s => s.id !== id); };
async function leave(ids) {                                 // after removing scripts, move on if the open one was among them
  ids.forEach(drop); if (ids.includes(cur?.id)) { clearTimeout(timer); dirty = false; cur = null; const n = [...list].sort((a, b) => b.modified - a.modified)[0]; n ? await openScript(n.id) : await create(); } else drawList();
}
const linked = s => lk().on && s?.src?.topic && s.src.host === lk().host;
async function archiveScript() {
  save(); const s = cur, name = lk().service, b = $('#arch'); b.disabled = true; const r = await cue.call('link', 'archive', s.src.topic, true); b.disabled = false;
  if (r.error) return notice(`Couldn’t archive it: ${r.error}`, 'Try again', archiveScript, 'Close');
  const full = []; for (const x of list.filter(y => y.src?.topic === s.src.topic && y.src.host === s.src.host)) { const y = x.id === s.id ? s : await cue.call('script-read', x.id); if (y === s || !editedHere(y)) full.push(y); }
  for (const y of full) await cue.call('script-trash', y.id); await leave(full.map(y => y.id)); if (tab === 'link') sync();
  notice(`Archived “${s.title || 'Untitled script'}” in Cue and ${name}.`, 'Undo', async () => {
    const u = await cue.call('link', 'archive', s.src.topic, false); if (u.error) return notice(`Couldn’t undo in ${name}: ${u.error}`, 'OK', () => { }, 'Close');
    for (const y of full) { cue.save(y); const row = { ...y, preview: clean(y.html).textContent.slice(0, 4000) }; delete row.html; list.push(row); } await openScript(s.id); if (tab === 'link') sync();
  }, 'Close');
}
async function pull(row, x) {
  const r = await cue.call('link', 'read', x.topic, x.format); if (r.error) return;
  if (row.id === cur?.id) save(); const s = row.id === cur?.id ? cur : await cue.call('script-read', row.id), v = { ...r.ok, html: imported(r.ok.text) }, now = sum(s.html), theirs = sum(v.html);
  if (now === theirs) return stamp(s, v);
  const edited = editedHere(s);
  if (edited || (s.id === cur?.id && st.playing)) { newer.set(s.id, { ...v, edited }); if (s.id === cur?.id) offer(); } else replace(s, v);
}
function stamp(s, v, more) { newer.delete(s.id); Object.assign(s, more); s.src = { ...s.src, at: v.at, ...(more?.html && { sum: sum(more.html) }) }; cue.save(s); const row = list.find(y => y.id === s.id); if (row) { Object.assign(row, s, more && { preview: v.text.slice(0, 4000) }); delete row.html; } }
function replace(s, v) {
  stamp(s, v, { html: v.html, title: v.title || s.title, modified: Date.now(), ...(s.id !== cur?.id && { unread: true }) });
  if (s.id === cur?.id) { clearTimeout(timer); $('#title').value = s.title; ed.replaceChildren(clean(s.html)); dirty = false; use(); count(); }
}
function notice(text, yes, onyes, no, onno, id = '') { const n = $('#notice'), [a, b] = n.querySelectorAll('button'); n.hidden = false; n.dataset.id = id; n.firstElementChild.textContent = text; a.textContent = yes; b.textContent = no; a.onclick = () => { n.hidden = true; onyes(); }; b.onclick = () => { n.hidden = true; onno?.(); }; }
function offer() {
  const s = cur, v = newer.get(s?.id), n = $('#notice'); if (!v) { if (n.dataset.id) n.hidden = true; return; }
  notice(v.edited ? `${lk().service} has a newer version. You’ve edited this one.` : `${lk().service} has a newer version of this script.`, v.edited ? 'Replace mine' : 'Update', () => { save(); if (s === cur) replace(s, v); }, v.edited ? 'Keep mine' : 'Not now', () => { if (v.edited) { save(); stamp(s, v); drawList(); } }, s.id);
}
function drawSort() { const b = $('#sort'), on = tab === 'link'; b.textContent = on ? syncing ? 'Refreshing…' : 'Refresh' : 'Sort'; b.disabled = on && !!syncing; b.title = on ? `Get the latest scripts from ${lk().service}` : 'Sort'; if (on) $('#menu').hidden = true; }
addEventListener('focus', () => { if (S && Date.now() - lastSync > 60e3) sync(); });
function drawRemote() {
  const q = $('#q').value.trim().toLowerCase(), l = (remote || []).filter(s => !q || (s.title + ' ' + s.channel).toLowerCase().includes(q));
  $('#list').replaceChildren(...l.map(s => el('button', { onclick: e => openRemote(s, e.currentTarget) }, el('b', { textContent: s.title || 'Untitled script' }), el('small', { textContent: [s.channel, s.format === 'short' ? 'Short' : 'Long', s.status].filter(Boolean).join(' · ') }))));
  if (!l.length) $('#list').append(el('p', { textContent: remoteErr || (!remote ? 'Loading…' : q ? 'No scripts match.' : `No scripts saved in ${lk().service} yet.`) }));
}
async function openRemote(x, b) {
  b.disabled = true; let have = twin(x); if (have) { if (x.at > have.src.at && newer.get(have.id)?.at !== x.at) await pull(have, x).catch(() => { }); return openScript(have.id); }
  const r = await cue.call('link', 'read', x.topic, x.format); b.disabled = false; if (r.error) { remoteErr = r.error; remote = []; return drawList(); }
  save(); show(keep(r.ok, await cue.call('new-id')));
}
function setTab(v) { tab = v; $$('#tab button').forEach(x => x.classList.toggle('on', x.dataset.v === v)); drawSort(); drawList(); if (v === 'link') sync(); }
function drawLink() {
  const l = lk(), t = $('#linktab'); t.hidden = !l.on; t.textContent = l.service || ''; if (!l.on && tab === 'link') setTab('all');
  $('#rec').hidden = $('#arch').hidden = !linked(cur); $('#arch').title = `Archives the topic in ${l.service || ''} and removes it from Cue`; $('#rec').textContent = cur?.src?.done ? 'Recorded' : 'Mark recorded'; $('#rec').disabled = !!cur?.src?.done; $('#rec').title = `Marks the topic as recorded in ${l.service || ''}`;
}
let linkMsg = '', linkText = '', linkName = '';
function linkPanel() {
  const l = lk(), msg = el('small', { className: 'note bad', textContent: linkMsg || l.error || '' });
  if (l.on) return [head('Connected'), el('small', { className: 'note', textContent: `${l.service} knows this PC as “${l.name}”. Ask your assistant to “send the script to ${l.name}” and it lands in your library.` }), msg, f(l.host, el('button', { className: 'btn', textContent: 'Disconnect', onclick: async e => { e.target.disabled = true; linkMsg = ''; await cue.call('link', 'disconnect'); draw(); } }))];
  const name = el('input', { value: linkName, placeholder: 'Like “Wes Cue”', maxLength: 30, ariaLabel: 'Name for this Cue', oninput: e => { linkName = e.target.value; } }), url = el('input', { value: linkText, placeholder: 'Paste the link', ariaLabel: 'Connection link', spellcheck: false, oninput: e => { linkText = e.target.value; } });
  const b = el('button', { className: 'btn main wide', textContent: 'Connect', onclick: async () => { b.disabled = true; b.textContent = 'Connecting…'; const r = await cue.call('link', 'connect', linkText, linkName); linkMsg = r.error || ''; if (!r.error) linkText = ''; draw(); } });
  return [head('Receive scripts'), el('small', { className: 'note', textContent: 'Optional. Connect a service that supports Cue, and it can send scripts straight to this PC.' }), el('ol', {}, el('li', { textContent: 'In that service, choose Connect a Cue and copy the link.' }), el('li', { textContent: 'Paste it here and give this PC a name.' })), f('Link', url, '', true), f('Name', name, '', true), b, msg];
}
function drawMenu() {
  const abc = S.sort === 'name' || S.sort === 'folder', item = (k, v, t) => el('button', { textContent: t, className: S[k] === v ? 'on' : '', onclick: () => { S[k] = v; if (k === 'sort') S.order = v === 'name' || v === 'folder' ? 'asc' : 'desc'; cue.send('change', { sort: S.sort, order: S.order }); $('#menu').hidden = true; drawList(); } });
  $('#menu').replaceChildren(el('p', { textContent: 'Sort by' }), item('sort', 'modified', 'Last modified'), item('sort', 'created', 'Date created'), item('sort', 'name', 'Name'), item('sort', 'folder', 'Folder'),
    el('p', { textContent: 'Order' }), item('order', abc ? 'asc' : 'desc', abc ? 'A to Z' : 'Newest first'), item('order', abc ? 'desc' : 'asc', abc ? 'Z to A' : 'Oldest first'));
}
let timer;
function save() {
  clearTimeout(timer); if (!dirty || !cur) return; dirty = false;
  Object.assign(cur, { title: $('#title').value.trim(), folder: $('#fold').value.trim(), html: ed.innerHTML, modified: Date.now() }); cue.save(cur);
  const row = { ...cur, preview: ed.innerText.slice(0, 4000) }; delete row.html; const i = list.findIndex(s => s.id === cur.id); if (i < 0) list.push(row); else list[i] = row; drawList();
}
function changed() { dirty = true; clearTimeout(timer); timer = setTimeout(() => { save(); use(); }, 500); count(); }
function use() { const x = extract(); words = x.words.length; cue.send('use-script', { id: cur.id, title: cur.title, ...x }); }
function count() {
  const x = extract().words.filter(w => !w.k).length, m = x / 160; ed.classList.toggle('empty', !ed.innerText.trim());
  $('#count').textContent = `${x.toLocaleString()} words to say · about ${m < 1 ? Math.round(m * 60) + ' sec' : Math.round(m) + ' min'}` + (st.open && words ? ` · ${Math.round(pos / words * 100)}% read` : '');
}
async function openScript(id) { save(); const s = await cue.call('script-read', id); if (s.unread) { delete s.unread; cue.save(s); delete list.find(x => x.id === id)?.unread; } show(s); }
function show(s) {
  cur = s; $('#title').value = s.title; $('#fold').value = s.folder || ''; ed.replaceChildren(clean(s.html || '')); if (!ed.firstChild) ed.append(el('p', {}, el('br')));
  $('#fav').textContent = s.fav ? '★' : '☆'; $('#fav').classList.toggle('on', !!s.fav); $('#scroll').scrollTop = 0; dirty = false; use(); count(); drawList(); drawLink(); offer();
}
async function create(title = '', html = '', imported) { save(); if (imported) { const box = el('div'); box.append(clean(html)); html = markTitles(box).innerHTML; } const now = Date.now(); show({ id: await cue.call('new-id'), title, html, folder: '', fav: false, created: now, modified: now }); dirty = true; save(); use(); }

// ---------- settings panels
const set = p => { Object.assign(S, p); if (p.accent) accent(p.accent); cue.send('change', p); };
const f = (label, input, note, full) => el('div', { className: 'f' + (full ? ' full' : '') }, full ? el('div', { textContent: label }) : el('label', {}, el('span', { textContent: label }), input), ...(full ? [input] : []), ...(note ? [el('small', { textContent: note })] : []));
const toggle = (k, label, note) => f(label, el('input', { type: 'checkbox', checked: S[k], onchange: e => set({ [k]: e.target.checked }) }), note);
function slider(k, label, min, max, unit = '%', step = 1, note) {
  const o = el('output', { textContent: S[k] + unit }), i = el('input', { type: 'range', min, max, step, ariaLabel: label, oninput: e => { o.textContent = e.target.value + unit; set({ [k]: +e.target.value }); } }); i.value = S[k];
  return el('div', { className: 'f' }, el('label', {}, el('span', { textContent: label }), o), i, ...(note ? [el('small', { textContent: note })] : []));
}
function select(k, opts, on) { const s = el('select', { ariaLabel: k, onchange: e => { set({ [k]: e.target.value }); on?.(); } }, ...opts.map(([v, t]) => el('option', { value: v, textContent: t }))); s.value = S[k]; return s; }
const head = (t, keys) => el('h3', {}, t, ...(keys ? [el('button', { textContent: 'Reset', onclick: () => { set(Object.fromEntries(keys.map(k => [k, D[k]]))); draw(); } })] : []));
const seg = (k, opts) => { const d = el('div', { className: 'seg' }, ...opts.map(([v, t]) => el('button', { textContent: t, className: S[k] === v ? 'on' : '', onclick: () => { set({ [k]: v }); draw(); } }))); return d; };
const KEYS = { play: 'Start or pause', next: 'Next paragraph', prev: 'Previous paragraph', start: 'Back to start', toggle: 'Show or close prompter', lock: 'Lock (click through)', bigger: 'Larger text', smaller: 'Smaller text', overlay: 'Show or hide overlays', pacing: 'Switch voice / constant' };
const CODES = { Space: 'Space', PageUp: 'PageUp', PageDown: 'PageDown', Home: 'Home', End: 'End', Insert: 'Insert', Delete: 'Delete', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Enter: 'Enter', Minus: '-', Equal: '=', Comma: ',', Period: '.', Slash: '/', Semicolon: ';', BracketLeft: '[', BracketRight: ']', Backslash: '\\' };
function keyButton(k) {
  const b = el('button', { className: 'key' + (st.keyErrors?.includes(k) ? ' bad' : ''), textContent: S.keys[k] || 'Not set' });
  b.onclick = () => { b.classList.add('rec'); b.textContent = 'Press keys…'; };
  b.onblur = () => { b.classList.remove('rec'); b.textContent = S.keys[k] || 'Not set'; };
  b.onkeydown = e => {
    if (!b.classList.contains('rec')) return; e.preventDefault(); e.stopPropagation(); if (e.key === 'Escape') return b.blur();
    const c = e.code, key = e.key === 'Backspace' ? '' : /^F\d+$/.test(c) ? c : /^Key/.test(c) ? c.slice(3) : /^Digit/.test(c) ? c.slice(5) : /^Numpad\d/.test(c) ? 'num' + c.slice(6) : CODES[c]; if (key === undefined) return;
    const mods = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift'].filter(Boolean); if (key && !mods.length && !/^F\d+$/.test(key)) { b.textContent = 'Add Ctrl, Alt or Shift'; return; }
    S.keys = { ...S.keys, [k]: key && [...mods, key].join('+') }; b.blur(); set({ keys: S.keys });
  };
  return f(KEYS[k], b, st.keyErrors?.includes(k) ? 'Another app is using this one. Pick a different one.' : '');
}
function draw() {
  $$('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.v === panel)); const p = $('#panel'), at = p.scrollTop, voice = S.pacing === 'voice'; let c;
  if (panel === 'controls') {
    const m = st.model || {}, mics = [...new Set([...(S.mic ? [S.mic] : []), ...(st.mics || [])])];
    c = [head('Scrolling', ['pacing', 'wpm', 'strict', 'readPos', 'smooth']), seg('pacing', [['voice', 'Follow my voice'], ['constant', 'Constant speed']]),
      ...(voice ? [
        f('Microphone', select('mic', mics.map(n => [n, n])), '', true), el('div', { className: 'meter' }, el('i', { id: 'lvl' })),
        el('div', { className: 'row' }, el('small', { className: 'note grow', id: 'micnote' }), el('button', { className: 'btn', textContent: 'Refresh', onclick: () => cue.send('engine', { c: 'devices' }) }), el('button', { id: 'mictest', className: 'btn', textContent: testing ? 'Stop test' : 'Test', onclick: micTest })),
        (() => { const d = slider('strict', 'Matching', 0, 1, '', .05, 'Strict ignores more of what isn’t in the script. Lenient copes better with loose wording.'); d.querySelector('output').hidden = true; d.insertBefore(el('div', { className: 'ends' }, el('span', { textContent: 'Lenient' }), el('span', { textContent: 'Strict' })), d.lastChild); return d; })(),
      ] : [slider('wpm', 'Speed', 60, 300, ' wpm', 5)]),
      slider('readPos', 'Reading position', 10, 80, '%', 1, 'How far down the window your current line sits. Higher up keeps your eyes nearer the camera.'), toggle('smooth', 'Smooth scrolling'),
      head('Highlights', ['dimRead', 'wordHighlight', 'marker', 'titles']), toggle('dimRead', 'Fade words already read'), toggle('wordHighlight', 'Highlight the next word'), toggle('marker', 'Reading line arrow'), toggle('titles', 'Show section titles', 'Cue never waits for you to say them, shown or not.'),
      head('Overlays', ['overlays', 'progress', 'progressPos', 'timer', 'outline']), toggle('overlays', 'Show overlays'), toggle('progress', 'Progress bar'), f('Progress position', select('progressPos', [['top', 'Top'], ['bottom', 'Bottom']])), toggle('timer', 'Timer'), toggle('outline', 'Outline', 'Lists your section titles.'),
      head('Window'), toggle('hide', 'Hide from recordings', 'Screen recorders and screenshots won’t see the prompter.'),
      ...(voice ? [head('Voice engine'), el('small', { className: 'note', textContent: m.state === 'ready' ? `English, ${m.label}. Runs on this PC.` : m.state === 'error' ? m.message : m.state === 'unloaded' ? 'Unloaded.' : m.state === 'needs' ? 'Not downloaded yet. Use the button at the top.' : m.state === 'downloading' ? 'Downloading…' : 'Loading…' }), f('', m.state === 'ready' ? el('button', { className: 'btn', textContent: 'Unload', title: 'Frees graphics memory', onclick: () => cue.send('engine', { c: 'unload' }) }) : el('button', { className: 'btn', textContent: 'Load', disabled: ['loading', 'needs', 'downloading'].includes(m.state), onclick: () => cue.send('engine', { c: 'load' }) }))] : []),
      head('Updates'), f('Version ' + st.version, el('button', { className: 'btn', id: 'chk', textContent: 'Check now', onclick: () => cue.send('update') })), el('small', { className: 'note', id: 'updnote' })];
  } else if (panel === 'appearance') {
    const color = (k, l) => f(l, el('input', { type: 'color', value: S[k], oninput: e => set({ [k]: e.target.value }) }));
    c = [head('Theme', ['accent']), color('accent', 'Accent color'), head('Text', ['font', 'size', 'color', 'align']), f('Font', select('font', ['Segoe UI', 'Arial', 'Verdana', 'Tahoma', 'Calibri', 'Georgia', 'Bahnschrift'].map(x => [x, x]))), slider('size', 'Size', 14, 160, ' px'), color('color', 'Color'), f('Align', select('align', [['left', 'Left'], ['center', 'Center']])),
      head('Background', ['bg', 'opacity']), color('bg', 'Color'), slider('opacity', 'Opacity', 0, 100), head('Spacing', ['line', 'para']), slider('line', 'Lines', 90, 220), slider('para', 'Paragraphs', 0, 200),
      head('Margins', ['marginV', 'marginH']), slider('marginV', 'Vertical', 0, 40), slider('marginH', 'Horizontal', 0, 35), head('Glass'), toggle('mirror', 'Mirror text', 'For a teleprompter with a glass reflector.')];
  } else if (panel === 'link') c = linkPanel();
  else c = [el('small', { className: 'note', textContent: 'These work while you’re in another app or a game, and from a Stream Deck Hotkey button. Click one, then press the new keys. Backspace clears it.' }), ...Object.keys(KEYS).map(keyButton), f('', el('button', { className: 'btn', textContent: 'Reset all', onclick: () => { set({ keys: { ...D.keys } }); draw(); } }))];
  p.replaceChildren(...c); p.scrollTop = at; micNote(); updNote();
}
let testing = false; function micTest() { testing = !testing; cue.send('engine', { c: 'monitor', on: testing }); draw(); }
function updNote() { const n = $('#updnote'), u = st.update || {}; if (n) n.textContent = { checking: 'Checking…', latest: 'You have the latest version.', downloading: `Downloading ${u.version}, ${u.pct}%`, ready: `${u.version} is ready. It installs when you restart or close Cue.`, error: 'Couldn’t check: ' + u.message, off: 'Updates are off in this copy.' }[u.state] || ''; }
function micNote() { const n = $('#micnote'); if (n) n.textContent = st.mic && !st.mic.ok ? st.mic.message : /mix/i.test(S.mic) ? 'This is a mix, so game and chat audio can confuse it. Pick your mic itself.' : testing || st.open ? 'Speak to check your level.' : 'Press Test and speak.'; }

// ---------- live state
function status() {
  const m = st.model || {}, l = $('#live'); let c = 'ok', t = 'Ready';
  const need = m.state === 'needs', gb = m.size > 1e9 ? (m.size / 1e9).toFixed(1) + ' GB' : Math.round(m.size / 1e6) + ' MB', u = st.update || {};
  $('#get').hidden = !need; $('#get').textContent = `Download voice engine (${gb})`; $('#upd').hidden = u.state !== 'ready'; $('#upd').textContent = `Restart to update to ${u.version}`; $('#upd').disabled = !!st.playing;
  if (m.state === 'loading') { c = 'wait'; t = 'Loading voice engine'; } else if (need) { c = 'wait'; t = m.message || 'One download needed before Cue can follow your voice'; } else if (m.state === 'downloading') { c = 'wait'; t = m.pct >= 100 ? 'Unpacking voice engine' : `Downloading voice engine, ${m.pct}%`; } else if (m.state === 'error') { c = 'bad'; t = m.message; } else if (st.mic && !st.mic.ok && S.pacing === 'voice') { c = 'bad'; t = 'Microphone: ' + st.mic.message; }
  else if (st.playing) { t = S.pacing === 'constant' ? 'Scrolling' : { following: 'Following you', offscript: 'Off script, holding your place', waiting: 'Listening' }[st.state] || 'Listening'; if (st.state === 'offscript' && S.pacing === 'voice') c = 'wait'; }
  l.className = c; l.lastElementChild.textContent = t; $('#go').textContent = st.playing ? 'Pause' : 'Start'; $('#open').textContent = st.open ? 'Close prompter' : 'Show prompter'; if (!st.playing) $('#heard').textContent = '';
}
cue.on('state', s => { const k = x => JSON.stringify([x.mics, x.model?.state, x.keyErrors, x.mic, panel === 'link' && x.link]), re = k(s) !== k(st); st = s; status(); drawLink(); if (re && !(panel === 'link' && $('#panel').contains(document.activeElement) && document.activeElement.tagName === 'INPUT') && !document.querySelector('.key.rec')) draw(); else { micNote(); updNote(); } count(); });
cue.on('settings', s => { accent(s.accent); const re = JSON.stringify(s) !== JSON.stringify(S); S = s; if (re && !$('#panel').matches(':active')) draw(); status(); });
cue.on('pos', m => { pos = m.word; if (m.heard) $('#heard').textContent = '\u200e' + 'Heard: ' + m.heard; count(); });
cue.on('level', v => { const i = $('#lvl'); if (i) i.style.width = Math.max(0, Math.min(100, (20 * Math.log10(v + 1e-5) + 60) / 60 * 100)) + '%'; });
cue.on('flush', save);

// ---------- wiring
ed.oninput = changed; $('#title').oninput = $('#fold').oninput = changed;
ed.onpaste = e => { e.preventDefault(); const h = e.clipboardData.getData('text/html'), t = e.clipboardData.getData('text/plain'); const box = el('div'); 
  box.append(clean(h || fromText(t))); markTitles(box);
  const one = box.children.length === 1 && box.firstChild.tagName === 'P'; 
  if (!one) {                                               // start on a plain empty line, or the pasted text inherits the heading it lands in
    if (!getSelection().isCollapsed) document.execCommand('delete');
    const at = getSelection().anchorNode, block = (at?.nodeType === 1 ? at : at?.parentElement)?.closest('h2,li,p');
    if (block && ed.contains(block) && block.textContent.trim()) document.execCommand('insertParagraph');
    if (block?.nodeName === 'LI') document.execCommand('outdent'); document.execCommand('formatBlock', false, 'P');
  }
  document.execCommand('insertHTML', false, one ? box.firstChild.innerHTML : box.innerHTML); };
document.execCommand('defaultParagraphSeparator', false, 'p');
$$('#tools button').forEach(b => { b.onmousedown = e => e.preventDefault(); b.onclick = () => { ed.focus(); b.dataset.b ? document.execCommand('formatBlock', false, b.dataset.b) : document.execCommand(b.dataset.c); }; });
$$('[data-a]').forEach(b => b.onclick = () => { if (dirty) { save(); use(); } cue.send('action', b.dataset.a); });
$('#new').onclick = async () => { await create(); $('#title').focus(); };
$('#imp').onclick = async () => { for (const x of await cue.call('import')) { if (x.error) { alert(`Couldn’t import ${x.title}: ${x.error}`); continue; } await create(x.title, x.blocks ? x.blocks.map(b => { const t = esc(b.t).replace(/\n/g, '<br>'); return b.h ? `<h2>${t}</h2>` : `<p>${b.b ? `<b>${t}</b>` : t}</p>`; }).join('') : fromText(x.text), true); } };
$('#del').onclick = async () => {
  save(); const s = cur, d = await cue.call('script-delete', s.id, s.title || 'Untitled script', linked(s) ? lk().service : ''); if (!d) return;
  if (d.archive) { const r = await cue.call('link', 'archive', s.src.topic, true); if (r.error) return notice(`Not deleted. Couldn’t archive it: ${r.error}`, 'Try again', () => $('#del').click(), 'Close'); }
  await cue.call('script-trash', s.id); await leave([s.id]); if (tab === 'link') sync();
};
$('#arch').onclick = archiveScript;
$('#fav').onclick = () => { cur.fav = !cur.fav; $('#fav').textContent = cur.fav ? '★' : '☆'; $('#fav').classList.toggle('on', cur.fav); dirty = true; save(); };
$('#get').onclick = () => cue.send('engine', { c: 'fetch' }); $('#upd').onclick = () => cue.send('update');
$('#folder').onclick = () => cue.send('open-data'); $('#q').oninput = drawList;
$('#sort').onclick = e => { e.stopPropagation(); if (tab === 'link') return sync(); drawMenu(); $('#menu').hidden = !$('#menu').hidden; }; document.addEventListener('click', e => { if (!e.target.closest('#menu')) $('#menu').hidden = true; });
$$('#tab button').forEach(b => b.onclick = () => setTab(b.dataset.v));
$('#rec').onclick = async () => { const s = cur, b = $('#rec'); b.disabled = true; const r = await cue.call('link', 'recorded', s.src.topic); if (r.error) { b.disabled = false; b.textContent = 'Try again'; b.title = r.error; return; } s.src.done = true; if (s === cur) { dirty = true; save(); drawLink(); } else cue.save(s); };
$$('#tabs button').forEach(b => b.onclick = () => { panel = b.dataset.v; $('#panel').scrollTop = 0; draw(); });
(async () => {
  const i = await cue.call('init'); S = i.settings; D = i.defaults; accent(S.accent); st = i.state; list = await cue.call('scripts'); draw(); status();
  const last = list.find(s => s.id === S.lastScript) || list.sort((a, b) => b.modified - a.modified)[0]; last ? await openScript(last.id) : await create();
})();
