const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('forgeTray', {
  choose: action => ipcRenderer.send('forge:tray-menu:action', action),
  onShown: callback => {
    const notify = () => callback();
    ipcRenderer.on('forge:tray-menu:shown', notify);
    return () => ipcRenderer.removeListener('forge:tray-menu:shown', notify);
  },
});
