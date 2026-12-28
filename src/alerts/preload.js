'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('orderAlert', {
  ready: () => ipcRenderer.invoke('alert:ready'),
  open: () => ipcRenderer.invoke('alert:open'),
  onShow: (listener) => { ipcRenderer.on('alert:show', (_event, order) => listener(order)); },
});
