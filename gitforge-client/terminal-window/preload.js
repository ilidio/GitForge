// Bridge for the terminal window only.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('terminal', {
  start: size => ipcRenderer.send('terminal:start', size),
  input: data => ipcRenderer.send('terminal:input', data),
  resize: size => ipcRenderer.send('terminal:resize', size),
  onData: listener => ipcRenderer.on('terminal:data', (_, data) => listener(data)),
  onExit: listener => ipcRenderer.on('terminal:exit', () => listener()),
});
