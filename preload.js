const { contextBridge, ipcRenderer: r } = require('electron');
const calls = ['init', 'scripts', 'script-read', 'new-id', 'script-delete', 'script-trash', 'import', 'link'], sends = ['use-script', 'change', 'action', 'seek', 'engine', 'open-data', 'drag', 'update', 'link-saved'], events = ['state', 'settings', 'pos', 'level', 'script', 'flush', 'link-items'];
contextBridge.exposeInMainWorld('cue', {
  call: (c, ...a) => calls.includes(c) ? r.invoke(c, ...a) : Promise.reject(new Error(c)),
  send: (c, ...a) => { if (sends.includes(c)) r.send(c, ...a); },
  save: s => r.sendSync('script-save', s),
  on: (c, f) => { if (events.includes(c)) r.on(c, (_, d) => f(d)); }
});
