'use strict';
const { contextBridge, ipcRenderer } = require('electron');

let handler = null;
const early = [];
const answer = async ({ id, method, args }) => {
  try {
    ipcRenderer.send('shell:rpc-reply', { id, ok: true, value: await handler(method, args) });
  } catch (e) {
    ipcRenderer.send('shell:rpc-reply', { id, ok: false, error: e.message });
  }
};
ipcRenderer.on('shell:rpc', (_e, message) => (handler ? answer(message) : early.push(message)));

contextBridge.exposeInMainWorld('host', {
  call: (method, args) => ipcRenderer.invoke('shell:call', method, args),
  serve: (fn) => {
    handler = fn;
    early.splice(0).forEach(answer);
  },
});
