const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('forgeTray', {
  choose: action => ipcRenderer.send('forge:tray-menu:action', action),
});
