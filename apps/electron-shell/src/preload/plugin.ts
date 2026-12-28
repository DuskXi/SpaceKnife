// What a plugin's page gets from the Electron shell (docs/plugins.md, section 2.1): one function that
// sends a text, one that takes who hears the texts for the page. The program's own script that runs
// before the page's (crates/sk-core/src/plugins/page/bridge.js) makes window.__sk of them, as it
// does in the Tauri shell. In a sandboxed process: no Node here.

import { contextBridge, ipcRenderer, webFrame } from "electron";

import bridge from "../../../../crates/sk-core/src/plugins/page/bridge.js?raw";

let hear: ((text: string) => void) | null = null;
ipcRenderer.on("plugin:text", (_e, text: unknown) => hear?.(String(text)));

contextBridge.exposeInMainWorld("skPlugin", {
  post: (text: unknown) => ipcRenderer.send("plugin:post", String(text)),
  listen: (f: (text: string) => void) => {
    hear ??= f; // once: the bridge, before anything of the page's runs
  },
});
webFrame.executeJavaScript(bridge).catch((err: unknown) => console.error("SpaceKnife:", err));
