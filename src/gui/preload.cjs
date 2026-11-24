const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("novetools", {
  isElectron: true,
  invoke(method, params = {}) {
    return ipcRenderer.invoke("novetools:rpc", method, params);
  },
  onEvent(callback) {
    const handler = (_event, payload) => {
      try {
        callback(payload);
      } catch (err) {
        console.error("[Novetools Preload Event Error]", err);
      }
    };
    ipcRenderer.on("novetools:event", handler);
    return () => {
      ipcRenderer.removeListener("novetools:event", handler);
    };
  },
});
