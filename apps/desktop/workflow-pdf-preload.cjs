const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('workflowPdfSource', {
  read: (start, end) => ipcRenderer.invoke('forge:workflow-pdf:read', start, end),
});
