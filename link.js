// Optional connection to a script service: it sends scripts to this Cue, and this Cue can open scripts stored there.
// Nothing is contacted until the user pastes a one-time link from that service. The key is kept encrypted by Windows.
const { safeStorage, powerMonitor } = require('electron');
const fs = require('fs'), path = require('path'), os = require('os');
const BUSY = 25e3, IDLE = 5 * 60e3, MAX = 3e6;

module.exports = ({ dir, dev, onState, onItems }) => {
  const file = path.join(dir, 'link.json'); let L = null, timer, polling = false, error = '';
  const state = () => L ? { on: true, name: L.name, service: L.service, host: new URL(L.origin).host, error } : { on: false, error };
  const tell = () => onState(state());
  const local = u => dev && u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname);
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8')); L = { ...s, token: safeStorage.decryptString(Buffer.from(s.token, 'base64')) };
  } catch (e) { if (e.code !== 'ENOENT') error = 'The saved connection could not be read. Connect again.'; }
  const forget = why => { L = null; error = why || ''; clearTimeout(timer); fs.rmSync(file, { force: true }); tell(); };

  async function call(p, body, l = L) {
    if (!l) throw new Error('Not connected.');
    let r, text = '';
    try {
      r = await fetch(l.origin + '/api/cue' + p, { method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(20000), body: body && JSON.stringify(body),
        headers: { ...(body && { 'content-type': 'application/json' }), ...(l.token && { authorization: 'Bearer ' + l.token }) } });
      const d = new TextDecoder(); let n = 0;
      if (r.body) for await (const c of r.body) { if ((n += c.length) > MAX) throw new Error('big'); text += d.decode(c, { stream: true }); }
    } catch { throw new Error(`Couldn’t reach ${new URL(l.origin).host}. Check your internet.`); }
    let j = {}; try { j = JSON.parse(text); } catch { }
    if (r.status === 401 && l.token && l === L) { forget('This Cue was disconnected. Connect it again to receive scripts.'); throw new Error(error); }
    if (!r.ok || !j || typeof j !== 'object') throw new Error(String(j?.error || `The service answered with an error (${r.status}).`).slice(0, 200));
    return j;
  }
  const str = (x, n) => String(x ?? '').slice(0, n);
  const item = x => ({ id: str(x.id, 40), title: str(x.title, 200), text: str(x.text, 100000), from: str(x.from, 60), topic: str(x.topicId, 80), format: x.format === 'short' ? 'short' : 'long', at: +x.at || 0 });

  async function poll() {
    clearTimeout(timer); if (!L || polling) return; polling = true; const l = L;
    try {
      const r = await call('/inbox'); if (l !== L) return;
      const items = (Array.isArray(r.items) ? r.items : []).slice(0, 20).map(item).filter(x => /^[\w-]{8,40}$/.test(x.id) && x.text);
      if (error) { error = ''; tell(); }
      if (items.length) { const kept = await onItems(items, L.service); if (kept.length) await call('/ack', { ids: kept }); }   // confirmed only once saved here
    } catch (e) { if (L && error !== e.message) { error = e.message; tell(); } }
    finally { polling = false; if (L) timer = setTimeout(poll, powerMonitor.getSystemIdleTime() < 300 ? BUSY : IDLE); }
  }
  return {
    state, poll,
    async connect(link, name) {
      let u; try { u = new URL(String(link).trim()); } catch { }
      const code = u?.hash.slice(1) || '';
      if (!u || !(u.protocol === 'https:' || local(u)) || !/^[A-Za-z0-9-]{8,80}$/.test(code)) throw new Error('That isn’t a Cue link. Copy the whole link and paste it here.');
      if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows can’t store the key safely on this account.');
      const r = await call('/link', { code, name: str(name, 30).trim() || os.userInfo().username + ' Cue' }, { origin: u.origin });
      if (!/^[\w-]{16,200}$/.test(r.token)) throw new Error('The service sent an answer Cue doesn’t understand.');
      L = { origin: u.origin, token: r.token, name: str(r.name, 40), service: str(r.service, 30) || u.host }; error = '';
      fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, JSON.stringify({ ...L, token: safeStorage.encryptString(L.token).toString('base64') }));
      tell(); poll();
    },
    async disconnect() { try { await call('/unlink', {}); } catch { } forget(); },
    async list() { const r = await call('/scripts'); return { archived: (Array.isArray(r.archived) ? r.archived : []).slice(0, 5000).map(x => str(x, 80)), scripts: (Array.isArray(r.scripts) ? r.scripts : []).slice(0, 300).map(x => ({ topic: str(x.topicId, 80), format: x.format === 'short' ? 'short' : 'long', title: str(x.title, 200), channel: str(x.channel, 40), status: str(x.status, 30), at: +x.at || 0 })) }; },
    async read(topic, format) { return item(await call(`/script?topic=${encodeURIComponent(topic)}&format=${encodeURIComponent(format)}`)); },
    async archive(topic, on) { await call('/archive', { topicId: topic, archived: !!on }); return true; },
    async recorded(topic) { return str((await call('/recorded', { topicId: topic })).status, 30); }
  };
};
