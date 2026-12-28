'use strict';
const { contextBridge, ipcRenderer } = require('electron');

// The waiter's window gets these two functions and nothing else from the computer.
contextBridge.exposeInMainWorld('bar', {
  call: (action, payload) => ipcRenderer.invoke('bar:call', action, payload),
  onState: (listener) => { ipcRenderer.on('bar:state', (_event, state) => listener(state)); },
});
