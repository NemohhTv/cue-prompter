const { app, BrowserWindow, ipcMain, screen, globalShortcut, dialog, shell, Menu } = require('electron');
const { spawn } = require('child_process');
const { autoUpdater } = require('electron-updater');
const fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');

const DATA = process.env.CUE_DATA || path.join(app.getPath('documents'), 'Cue Prompter');   // scripts and settings
app.setPath('userData', process.env.CUE_DATA ? path.join(DATA, '.browser') : path.join(os.homedir(), '.cue-prompter'));
app.setAppUserModelId('com.nemohhtv.cueprompter');
const SCRIPTS = path.join(DATA, 'scripts'), SETTINGS = path.join(DATA, 'settings.json');
const DEFAULTS = {
  pacing: 'voice', wpm: 160, mic: '', strict: .5, readPos: 35, smooth: true, dimRead: true, wordHighlight: false, marker: true, titles: true,
  overlays: true, progress: true, progressPos: 'bottom', timer: true, outline: false,
  accent: '#6cc7ff', font: 'Segoe UI', size: 44, color: '#ffffff', bg: '#000000', opacity: 85, line: 135, para: 60, marginV: 0, marginH: 7, align: 'left', mirror: false,
  hide: true, bounds: null, sort: 'modified', order: 'desc', lastScript: null,
  keys: { play: 'Ctrl+Alt+Enter', next: 'Ctrl+Alt+PageDown', prev: 'Ctrl+Alt+PageUp', start: 'Ctrl+Alt+Home', toggle: 'Ctrl+Alt+P', lock: 'Ctrl+Alt+L', bigger: '', smaller: '', overlay: '', pacing: '' }
};
let link; const waiting = new Map();                       // scripts handed to the window, waiting to be saved
let S, win, prompter, engine, quitting = false, playing = false, locked = false, script = { id: null, title: '', blocks: [], words: [] }, pos = 0;
const status = { model: { state: 'loading' }, mics: [], mic: null, state: 'stopped', keyErrors: [], link: { on: false }, update: { state: 'idle' }, version: app.getVersion() };

// ---------- storage
const writeSafe = (f, t) => { fs.writeFileSync(f + '.tmp', t); fs.renameSync(f + '.tmp', f); };
const okId = id => /^[\w-]{1,64}$/.test(id);
const fileOf = id => { if (!okId(id)) throw new Error('bad id'); return path.join(SCRIPTS, id + '.json'); };
function loadSettings() {
  fs.mkdirSync(SCRIPTS, { recursive: true });
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(SETTINGS, 'utf8')); }
  catch (e) { if (e.code !== 'ENOENT') try { fs.renameSync(SETTINGS, SETTINGS + '.broken'); } catch { } }
  S = { ...DEFAULTS, ...saved, keys: { ...DEFAULTS.keys, ...saved.keys } };
}
let saveTimer; const saveSettings = () => { clearTimeout(saveTimer); saveTimer = setTimeout(() => writeSafe(SETTINGS, JSON.stringify(S, null, 1)), 300); };
function listScripts() {
  return fs.readdirSync(SCRIPTS).filter(f => f.endsWith('.json')).flatMap(f => {
    try { const s = JSON.parse(fs.readFileSync(path.join(SCRIPTS, f), 'utf8')); return okId(s.id) ? [{ ...s, html: undefined, preview: String(s.html).replace(/<[^>]+>/g, ' ').slice(0, 4000) }] : []; } catch { return []; }
  });
}

// ---------- messages
const toMain = (ch, d) => win && !win.isDestroyed() && win.webContents.send(ch, d);
const toPrompter = (ch, d) => prompter && !prompter.isDestroyed() && prompter.webContents.send(ch, d);
const both = (ch, d) => { toMain(ch, d); toPrompter(ch, d); };
const pushState = () => both('state', { ...status, playing, locked, open: !!prompter, pos });

// ---------- voice engine
let restarts = 0;
function startEngine() {
  const packed = path.join(process.resourcesPath, 'engine', 'cue-engine.exe');
  const own = path.join(process.env.LOCALAPPDATA || '', 'Programs/Python/Python312/python.exe');
  const [exe, args] = app.isPackaged ? [packed, []] : process.env.CUE_ENGINE ? [process.env.CUE_ENGINE, []] : [fs.existsSync(own) ? own : 'python', ['-u', path.join(__dirname, 'engine', 'engine.py')]];
  engine = spawn(exe, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let buf = '', err = '';
  const me = engine; let gone = false;
  engine.stdin.on('error', () => { });
  engine.stdout.setEncoding('utf8').on('data', d => {
    buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); try { fromEngine(JSON.parse(l)); } catch { } }
  });
  engine.stderr.setEncoding('utf8').on('data', d => { err = (err + d).slice(-1500); if (process.env.CUE_DEBUG) process.stderr.write(d); });
  const ended = why => {
    if (gone || quitting || me !== engine) return; gone = true; playing = false;
    status.model = { state: 'error', message: 'The voice engine stopped. ' + why }; pushState();
    if (restarts++ < 3) setTimeout(startEngine, 1500);
  };
  engine.on('error', e => ended(e.message)); engine.on('exit', () => ended(err.trim().split('\n').pop() || ''));
  tell({ c: 'strict', v: S.strict }); if (S.mic) tell({ c: 'mic', name: S.mic }); sendScript(); if (prompter) tell({ c: 'monitor', on: true });
}
const tell = m => engine && engine.stdin.writable && engine.stdin.write(JSON.stringify(m) + '\n');
const sendScript = () => tell({ c: 'script', words: script.words, pos });
function bestMic(names) {
  const rank = n => /steam|mix|stereo|aux|line in|virtual|cable/i.test(n) ? 0 : /xlr mic 1/i.test(n) ? 3 : /mic/i.test(n) ? 2 : 1;
  return [...names].sort((a, b) => rank(b) - rank(a))[0] || '';
}
const docxWaiting = new Map();
function fromEngine(m) {
  if (m.ev === 'pos') { if (playing && S.pacing === 'voice') { pos = m.word = past(m.word); both('pos', m); } }
  else if (m.ev === 'level') both('level', m.v);
  else if (m.ev === 'state') { status.state = m.state; pushState(); }
  else if (m.ev === 'model') { status.model = m; if (m.state === 'ready') restarts = 0; pushState(); }
  else if (m.ev === 'mic') { status.mic = m; pushState(); }
  else if (m.ev === 'devices') {
    status.mics = m.names;
    if (!S.mic && m.names.length) { S.mic = bestMic(m.names); saveSettings(); tell({ c: 'mic', name: S.mic }); both('settings', S); }
    pushState();
  }
  else if (m.ev === 'docx') { docxWaiting.get(m.id)?.(m); docxWaiting.delete(m.id); }
}

// ---------- playback
function play(on = !playing) {
  if (on && !script.words.length) return;
  if (on && !prompter) openPrompter();
  playing = on;
  if (S.pacing === 'voice') tell({ c: on ? 'start' : 'stop' }); else { tell({ c: 'stop' }); }
  pushState();
}
// Section titles are never read out, so the reading position never stops on one
const past = w => { while (script.words[w]?.k === 'heading') w++; return w; };
function seek(word, tellPrompter = true) {
  const reset = word <= 0; pos = past(Math.max(0, Math.min(script.words.length, word | 0))); tell({ c: 'seek', word: pos });
  if (tellPrompter) toPrompter('pos', { word: pos, rate: 0, jump: true, reset });
  toMain('pos', { word: pos, rate: 0, jump: true });
}
function para(dir) {
  const starts = script.blocks.filter(b => b.words.length && b.type !== 'heading').map(b => b.words[0].i);
  if (dir > 0) seek(starts.find(s => s > pos) ?? pos);
  else seek([...starts].reverse().find(s => s < pos - 3) ?? 0);
}
function change(patch) {
  const pacing = patch.pacing && patch.pacing !== S.pacing;
  if (pacing && playing) play(false);
  Object.assign(S, patch); saveSettings();
  if ('mic' in patch) tell({ c: 'mic', name: S.mic });
  if ('strict' in patch) tell({ c: 'strict', v: S.strict });
  if ('hide' in patch && prompter) prompter.setContentProtection(S.hide);
  if ('keys' in patch) bindKeys();
  both('settings', S);
}
const ACTIONS = {
  play: () => play(), next: () => para(1), prev: () => para(-1), start: () => seek(0), toggle: () => prompter ? prompter.close() : openPrompter(),
  lock: () => setLock(!locked), bigger: () => change({ size: Math.min(160, S.size + 2) }), smaller: () => change({ size: Math.max(14, S.size - 2) }),
  overlay: () => change({ overlays: !S.overlays }), pacing: () => change({ pacing: S.pacing === 'voice' ? 'constant' : 'voice' })
};
function bindKeys() {
  globalShortcut.unregisterAll(); status.keyErrors = [];
  for (const [k, a] of Object.entries(S.keys)) if (a && ACTIONS[k]) {
    let ok = false; try { ok = globalShortcut.register(a, ACTIONS[k]); } catch { }
    if (!ok) status.keyErrors.push(k);
  }
  pushState();
}
function setLock(on) { locked = on && !!prompter; prompter?.setIgnoreMouseEvents(locked, { forward: true }); pushState(); }

// ---------- windows
const web = { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: true };
function openMain() {
  win = new BrowserWindow({ width: 1320, height: 840, minWidth: 940, minHeight: 600, backgroundColor: '#17181a', title: 'Cue', icon: path.join(__dirname, 'icon.ico'), autoHideMenuBar: true, show: false, webPreferences: web,
    titleBarStyle: 'hidden', titleBarOverlay: { color: '#17181a', symbolColor: '#c9c7c2', height: 44 } });
  win.loadFile('ui/main.html'); win.once('ready-to-show', () => win.show());
  win.on('focus', () => link?.poll());
  win.on('close', e => { if (!quitting) { e.preventDefault(); toMain('flush'); quitting = true; setTimeout(() => app.quit(), 250); } });
}
function startBounds() {
  const b = S.bounds;
  if (b && screen.getAllDisplays().some(d => b.x + 80 < d.workArea.x + d.workArea.width && b.x + b.width - 80 > d.workArea.x && b.y >= d.workArea.y - 10 && b.y + 60 < d.workArea.y + d.workArea.height)) return b;
  const a = screen.getPrimaryDisplay().workArea, w = Math.min(980, a.width - 80), h = 340;
  return { x: Math.round(a.x + (a.width - w) / 2), y: a.y + 12, width: w, height: h };                        // top centre: closest to the camera
}
function openPrompter() {
  if (prompter) return prompter.showInactive();
  prompter = new BrowserWindow({ ...(box = startBounds()), frame: false, transparent: true, hasShadow: false, resizable: false, maximizable: false, minimizable: false, focusable: false, skipTaskbar: true,
    alwaysOnTop: true, show: false, title: 'Cue Prompter', webPreferences: { ...web, backgroundThrottling: false } });
  prompter.setAlwaysOnTop(true, 'screen-saver'); prompter.setContentProtection(S.hide);
  prompter.loadFile('ui/prompter.html'); prompter.once('ready-to-show', () => prompter?.showInactive());
  prompter.on('closed', () => { prompter = null; locked = false; clearInterval(drag); if (playing) play(false); tell({ c: 'monitor', on: false }); if (!quitting) pushState(); });
  tell({ c: 'monitor', on: true }); pushState();
}
let drag, box;                                             // box: exact size we asked for. Reading it back drifts at 175% scaling
ipcMain.on('drag', (e, mode) => {
  clearInterval(drag); if (!prompter || e.sender !== prompter.webContents) return;
  if (!mode) { S.bounds = box; saveSettings(); return; }
  const c0 = screen.getCursorScreenPoint(), b0 = { ...box }; let last = '';
  drag = setInterval(() => {
    if (!prompter) return clearInterval(drag);
    const c = screen.getCursorScreenPoint(), dx = c.x - c0.x, dy = c.y - c0.y, b = { ...b0 };
    if (mode === 'move') { b.x += dx; b.y += dy; }
    if (mode.includes('e')&& mode !== 'move') b.width = Math.max(320, b0.width + dx);
    if (mode.includes('s')) b.height = Math.max(120, b0.height + dy);
    if (mode.includes('w')) { b.width = Math.max(320, b0.width - dx); b.x = b0.x + b0.width - b.width; }
    if (mode.includes('n')) { b.height = Math.max(120, b0.height - dy); b.y = b0.y + b0.height - b.height; }
    const k = JSON.stringify(b); if (k !== last) { last = k; box = b; prompter.setBounds(b); }
  }, 8);
});

ipcMain.handle('init', () => ({ settings: S, defaults: DEFAULTS, state: { ...status, playing, locked, open: !!prompter, pos }, script, data: DATA }));
ipcMain.handle('scripts', () => listScripts());
ipcMain.handle('script-read', (e, id) => JSON.parse(fs.readFileSync(fileOf(id), 'utf8')));
ipcMain.on('script-save', (e, s) => { writeSafe(fileOf(s.id), JSON.stringify(s, null, 1)); e.returnValue = true; });
ipcMain.handle('new-id', () => crypto.randomUUID());
ipcMain.handle('script-delete', async (e, id, title, service) => {               // service: also offer to archive it there
  const r = await dialog.showMessageBox(win, { type: 'question', buttons: ['Move to Recycle Bin', 'Cancel'], defaultId: 1, cancelId: 1, message: `Delete “${title}”?`, detail: 'It goes to the Recycle Bin, so you can restore it.', ...(service && { checkboxLabel: `Also archive the topic in ${service}`, checkboxChecked: true }) });
  return r.response ? null : { archive: !!service && r.checkboxChecked };
});
ipcMain.handle('script-trash', async (e, id) => { await shell.trashItem(fileOf(id)); return true; });
ipcMain.handle('import', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], filters: [{ name: 'Scripts', extensions: ['txt', 'md', 'docx'] }] });
  const out = [];
  for (const f of r.filePaths) {
    const title = path.basename(f).replace(/\.\w+$/, '');
    if (/\.docx$/i.test(f)) {
      const id = crypto.randomUUID();
      out.push({ title, ...await new Promise(res => { docxWaiting.set(id, res); tell({ c: 'docx', id, path: f }); setTimeout(() => { if (docxWaiting.delete(id)) res({ error: 'The voice engine did not answer' }); }, 15000); }) });
    } else out.push({ title, text: fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '') });
  }
  return out;
});
ipcMain.on('use-script', (e, s) => {                       // the editor sends the text to prompt from
  const same = s.id === script.id;
  if (same) {                                              // edited while open: keep the reader's place
    let k = 0; while (k < pos && script.words[k]?.t === s.words[k]?.t) k++;
    if (k < pos) pos = Math.max(k, Math.min(s.words.length, pos + s.words.length - script.words.length));
  } else { pos = 0; if (playing) play(false); }
  script = s; pos = past(pos); if (S.lastScript !== s.id) { S.lastScript = s.id; saveSettings(); }
  sendScript(); toPrompter('script', { ...script, pos }); toMain('pos', { word: pos, rate: 0, jump: true });
});
ipcMain.on('change', (e, p) => change(p));
ipcMain.on('action', (e, a) => ACTIONS[a]?.());
ipcMain.on('seek', (e, w, silent) => { if (silent) { pos = w; toMain('pos', { word: w, rate: 0 }); } else seek(w, e.sender !== prompter?.webContents); });
ipcMain.on('engine', (e, m) => { if (['devices', 'load', 'unload', 'monitor', 'fetch'].includes(m.c)) { if (m.c === 'unload' && playing) play(false); if (m.c === 'monitor' && prompter) return; tell(m); } });
// ---------- updates: downloaded in the background, installed only when the user asks or on the next quit
const updating = (state, more) => { status.update = { ...more, state }; pushState(); };
function checkUpdates() {
  if (!app.isPackaged || process.env.CUE_TEST) return updating('off');
  if (['checking', 'downloading', 'ready'].includes(status.update.state)) return;
  autoUpdater.checkForUpdates().catch(() => { });
}
autoUpdater.on('checking-for-update', () => updating('checking'));
autoUpdater.on('update-not-available', () => updating('latest'));
autoUpdater.on('update-available', i => updating('downloading', { version: i.version, pct: 0 }));
autoUpdater.on('download-progress', p => updating('downloading', { ...status.update, pct: Math.round(p.percent) }));
autoUpdater.on('update-downloaded', i => updating('ready', { version: i.version }));
autoUpdater.on('error', e => updating('error', { message: String(e?.message || e).split('\n')[0].slice(0, 200) }));
ipcMain.on('update', () => {
  if (status.update.state !== 'ready') return checkUpdates();
  toMain('flush'); quitting = true; setTimeout(() => autoUpdater.quitAndInstall(true, true), 300);
});
// ---------- scripts from a connected service
function startLink() {
  link = require('./link')({ dir: app.getPath('userData'), dev: !app.isPackaged, onState: s => { status.link = s; pushState(); },
    onItems: (items, service) => new Promise(res => { const id = crypto.randomUUID(); waiting.set(id, res); toMain('link-items', { id, items, service }); setTimeout(() => { if (waiting.delete(id)) res([]); }, 15000); }) });
  status.link = link.state(); setTimeout(link.poll, 1500);
}
ipcMain.on('link-saved', (e, id, ids) => { waiting.get(id)?.(ids); waiting.delete(id); });
ipcMain.handle('link', async (e, what, ...a) => { if (!['connect', 'disconnect', 'list', 'read', 'recorded', 'archive'].includes(what)) return { error: what }; try { return { ok: await link[what](...a) }; } catch (x) { return { error: x.message }; } });
ipcMain.on('open-data', () => shell.openPath(SCRIPTS));

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.on('web-contents-created', (e, c) => { c.setWindowOpenHandler(() => ({ action: 'deny' })); c.on('will-navigate', ev => ev.preventDefault()); });
  app.whenReady().then(() => {
    loadSettings(); if (!app.isPackaged) fixShortcut(); startLink(); openMain(); startEngine(); bindKeys(); checkUpdates(); setInterval(checkUpdates, 4 * 3600e3);
    if (!app.isPackaged && process.env.CUE_TEST) require(process.env.CUE_TEST)({ app, S, get win() { return win; }, get prompter() { return prompter; }, get pos() { return pos; }, get status() { return status; }, play, change, seek, ACTIONS, link });
  });
  app.on('before-quit', () => { quitting = true; }); app.on('will-quit', () => { globalShortcut.unregisterAll(); clearTimeout(saveTimer); if (S) writeSafe(SETTINGS, JSON.stringify(S, null, 1)); engine?.stdin.end(); });
  app.on('window-all-closed', () => app.quit());
}
// The desktop shortcut follows the app if its folder is moved.
function fixShortcut() {
  const l = path.join(app.getPath('desktop'), 'Cue Prompter.lnk'), want = { target: process.execPath, args: `"${__dirname}"`, cwd: __dirname, icon: path.join(__dirname, 'icon.ico'), iconIndex: 0, description: 'Voice-following teleprompter' };
  try { if (fs.existsSync(l) && shell.readShortcutLink(l).args !== want.args) shell.writeShortcutLink(l, 'replace', want); } catch { }
}
