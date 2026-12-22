// 独立插件 WebContentsView 的 preload：只有一条能发字符串的通道，别的什么都没有。
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("skPlugin", { post: (text) => ipcRenderer.send("plugin:post", String(text)) });
