const $ = s => document.querySelector(s), root = document.documentElement.style;
let S, st = {}, script = { blocks: [], words: [] }, els = [], lines = [], lineOf = [];
let pos = 0, base = 0, rate = 0, at = 0, y = 0, vy = 0, shown = -1, elapsed = 0, last = performance.now(), readY = 0, scrub = null;

function build(s) {
  script = s; els = [];
  $('#text').replaceChildren(...s.blocks.map(b => {
    const d = document.createElement('div'); d.className = 'b ' + b.type;
    b.words.forEach((w, n) => {
      if (w.br) d.append(document.createElement('br'));
      const e = document.createElement('span'); e.className = 'w' + (w.k === 'cue' ? ' cue' : ''); e.textContent = w.t; e.dataset.i = w.i;
      if (w.b) e.style.fontWeight = 750; if (w.it) e.style.fontStyle = 'italic'; if (w.u) e.style.textDecoration = 'underline';
      if (n && !w.br) d.append(' '); d.append(e); els[w.i] = e;
    });
    if (!b.words.length) d.append(document.createElement('br'));
    return d;
  }));
  $('#outline').replaceChildren(...s.blocks.filter(b => b.type === 'heading' && b.words.length).map(b => { const d = document.createElement('div'); d.textContent = b.words.map(w => w.t).join(' '); d.dataset.i = b.words[0].i; return d; }));
  shown = -1; jump(s.pos || 0); layout();
}
function layout() {
  if (!S) return;
  const stage = $('#stage').clientHeight; readY = stage * S.readPos / 100; lines = []; lineOf = [];
  els.forEach((e, i) => {
    if (!S.titles && script.words[i].k === 'heading') { lineOf[i] = lines.length; return; }        // hidden: belongs to the next line
    const top = e.offsetTop, h = e.offsetHeight; let l = lines[lines.length - 1];
    if (!l || Math.abs(top - l.top) > h * .6) lines.push(l = { top, mid: top + h / 2, a: i, b: i });
    l.b = i; lineOf[i] = lines.length - 1;
  });
  $('#mark').style.top = $('#stage').offsetTop + readY + 'px';
  y = goal(); vy = 0; paint();
}
// Scroll height for a fractional word position: glides through a line instead of stepping line by line.
function yAt(p) {
  if (!lines.length) return 0;
  const i = Math.min(els.length - 1, Math.max(0, Math.floor(p))), n = Math.min(lineOf[i], lines.length - 1), l = lines[n], next = lines[n + 1];
  if (!S.smooth || !next) return l.mid;
  return l.mid + (next.mid - l.mid) * Math.min(1, Math.max(0, (p - l.a) / (l.b - l.a + 1)));
}
function lead(now) {                                       // carry on at the measured pace between voice updates
  return st.playing && S.pacing === 'voice' ? Math.min(rate * Math.min((now - at) / 1000, .45), 1.6) : 0;
}
const goal = (now = performance.now()) => yAt(Math.min(els.length, base + lead(now)));
const past = w => { while (script.words[w]?.k === 'heading') w++; return w; };                     // titles are not read out
function jump(w) { w = past(w); pos = base = w; rate = 0; at = performance.now(); }

function frame(now) {
  const dt = Math.min(.05, (now - last) / 1000); last = now;
  if (S) {
    if (st.playing) {
      elapsed += dt;
      if (S.pacing === 'constant' && scrub === null) {
        base = Math.min(els.length, base + S.wpm / 60 * dt); if (script.words[Math.floor(base)]?.k === 'heading') base = past(Math.floor(base));
        if (Math.floor(base) !== pos) { pos = Math.floor(base); if (pos % 3 === 0) cue.send('seek', pos, true); }
        if (base >= els.length) cue.send('action', 'play');
      }
    }
    const w = S.pacing === 'constant' && st.playing ? 14 : 5.2, g = goal(now);     // critically damped spring: no jerks, no overshoot
    const a = w * w * (g - y) - 2 * w * vy; vy += a * dt; y += vy * dt;
    if (Math.abs(g - y) < .05 && Math.abs(vy) < .5) { y = g; vy = 0; }
    paint();
  }
  requestAnimationFrame(frame);
}
let lastT = '', lastY;
function paint() {
  const t = readY - y; if (t !== lastY) { $('#text').style.transform = `translate3d(0,${t.toFixed(2)}px,0)`; lastY = t; }
  if (pos !== shown) {
    const from = shown < 0 ? 0 : Math.min(shown, pos), to = shown < 0 ? els.length : Math.max(shown, pos);
    for (let i = from; i < to; i++) els[i]?.classList.toggle('read', i < pos);
    $('.now')?.classList.remove('now'); els[pos]?.classList.add('now'); shown = pos;
    $('#prog i').style.width = (els.length ? pos / els.length * 100 : 0) + '%';
    let on; for (const d of $('#outline').children) { d.classList.remove('on'); if (+d.dataset.i <= pos) on = d; } on?.classList.add('on');
  }
  const s = Math.floor(elapsed), txt = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); if (txt !== lastT) $('#timer').textContent = lastT = txt;
}
function style() {
  accent(S.accent);
  root.setProperty('--fg', S.color); root.setProperty('--bg', S.bg); root.setProperty('--op', Math.max(.01, S.opacity / 100)); root.setProperty('--font', `"${S.font}","Segoe UI",sans-serif`);
  root.setProperty('--size', S.size + 'px'); root.setProperty('--line', S.line / 100); root.setProperty('--para', S.para / 100 + 'em'); root.setProperty('--align', S.align);
  root.setProperty('--mh', Math.max(S.marginH, 0) + 1 + '%'); root.setProperty('--mv', S.marginV / 2 + 'vh');
  $('#stage').classList.toggle('mirror', S.mirror); $('#mir').classList.toggle('on', S.mirror); $('#text').className = (S.dimRead ? 'dim ' : '') + (S.wordHighlight ? 'hl' : '');
  $('#text').classList.toggle('notitles', !S.titles); $('#mark').hidden = !S.marker; $('#timer').hidden = !(S.overlays && S.timer); $('#prog').hidden = !(S.overlays && S.progress); $('#outline').hidden = !(S.overlays && S.outline) || !$('#outline').children.length;
  $('#prog').style.top = S.progressPos === 'top' ? 0 : 'auto'; $('#prog').style.bottom = S.progressPos === 'top' ? 'auto' : 0; layout();
}
function status() {
  const d = $('#dot'), m = st.model || {}; let c = '', t = '';
  if (S.pacing === 'constant') t = st.playing ? '' : 'Paused';
  else if (m.state === 'loading') { c = 'loading'; t = 'Loading voice engine'; }
  else if (m.state === 'needs' || m.state === 'downloading') { c = 'loading'; t = 'Voice engine not ready. See the Cue window'; }
  else if (m.state === 'error') { c = 'bad'; t = 'Voice engine error. See the Cue window'; }
  else if (st.mic && !st.mic.ok) { c = 'bad'; t = 'Microphone not working'; }
  else if (!st.playing) t = 'Paused';
  else if (st.state === 'following') c = 'following';
  else if (st.state === 'offscript') { c = 'offscript'; t = 'Holding'; }
  else t = 'Listening';
  if (st.locked) t = (t ? t + ' · ' : '') + 'Locked';
  d.className = c + (t ? '' : ' quiet'); d.lastElementChild.textContent = t;
  $('#pp').setAttribute('d', st.playing ? 'M6 4h4v16H6zM14 4h4v16h-4z' : 'M7 4l13 8-13 8z');
  document.body.classList.toggle('locked', !!st.locked);
}
cue.on('state', s => { if (s.playing !== st.playing) { at = performance.now(); if (!s.playing) rate = 0; } st = s; status(); });
cue.on('settings', s => { S = s; style(); status(); });
cue.on('script', build);
cue.on('pos', m => { if (scrub !== null) return; pos = base = m.word; rate = m.rate; at = performance.now(); if (m.reset) elapsed = 0; });

// mouse: drag to move, click a word to jump there, wheel to scroll
let down = null;
$('#stage').onpointerdown = e => { if (e.button) return; down = { x: e.screenX, y: e.screenY, t: e.target }; $('#stage').setPointerCapture(e.pointerId); };
$('#stage').onpointermove = e => { if (down && !down.drag && Math.hypot(e.screenX - down.x, e.screenY - down.y) > 5) { down.drag = true; cue.send('drag', 'move'); } };
const up = e => { if (!down) return; if (down.drag) cue.send('drag', null); else if (e.type === 'pointerup' && down.t.dataset.i) { jump(+down.t.dataset.i); cue.send('seek', pos); } down = null; };
$('#stage').onpointerup = up; $('#stage').onpointercancel = up;
document.querySelectorAll('.g').forEach(g => { g.onpointerdown = e => { g.setPointerCapture(e.pointerId); cue.send('drag', g.dataset.g); }; g.onpointerup = g.onpointercancel = () => cue.send('drag', null); });
let wheel;
addEventListener('wheel', e => {
  if (!lines.length) return; if (e.ctrlKey) return cue.send('action', e.deltaY < 0 ? 'bigger' : 'smaller');
  scrub ??= yAt(base); scrub = Math.max(lines[0].mid, Math.min(lines[lines.length - 1].mid, scrub + e.deltaY * .6));
  const l = lines.reduce((a, b) => Math.abs(b.mid - scrub) < Math.abs(a.mid - scrub) ? b : a); jump(l.a);
  clearTimeout(wheel); wheel = setTimeout(() => { scrub = null; cue.send('seek', pos); }, 160);
}, { passive: true });
document.onpointerenter = () => document.body.classList.add('over'); document.documentElement.onmouseleave = () => document.body.classList.remove('over'); document.onmousemove = () => document.body.classList.add('over');
document.querySelectorAll('[data-a]').forEach(b => b.onclick = () => cue.send('action', b.dataset.a));
$('#mir').onclick = () => cue.send('change', { mirror: !S.mirror });
addEventListener('resize', layout); document.fonts.ready.then(layout);
cue.call('init').then(i => { S = i.settings; st = i.state; build({ ...i.script, pos: i.state.pos }); style(); status(); requestAnimationFrame(frame); });
