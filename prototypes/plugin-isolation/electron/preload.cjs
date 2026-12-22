// 和 apps/electron-shell/src/preload/index.ts 同样的桥（同一个名字、同样按白名单放行），多了几个验证用的频道。
const { contextBridge, ipcRenderer } = require("electron");
const INVOKE = new Set(["sk:backend", "sk:openPath", "sk:probe_config", "sk:probe_report", "sk:pong"]);
contextBridge.exposeInMainWorld("skElectron", {
  platform: process.platform,
  invoke: (channel, ...args) => (INVOKE.has(channel) ? ipcRenderer.invoke(channel, ...args) : Promise.reject(new Error(`not a SpaceKnife call: ${channel}`))),
});
