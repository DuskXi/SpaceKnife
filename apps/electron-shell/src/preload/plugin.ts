// What a plugin's page gets from the Electron shell (docs/plugins.md, section 2.1): one function that
// sends a text, one that takes who hears the texts for the page. The program's own script that runs
// before the page's (crates/sk-core/src/plugins/page/bridge.js) makes window.__sk of them, as it
// does in the Tauri shell. In a sandboxed process: no Node here.
//
// This runs in every frame. A frame in the page gets neither function: only the script, which there
// just takes things away.

import { contextBridge, ipcRenderer, webFrame } from "electron";

import bridge from "../../../../crates/sk-core/src/plugins/page/bridge.js?raw";
import { Rate } from "../shared/rate";

// a file dropped on the page would hand it the content; from here too, before any script of the
// page's and out of its reach
for (const type of ["dragenter", "dragover", "drop"]) {
  window.addEventListener(
    type,
    (e) => {
      const data = (e as DragEvent).dataTransfer;
      if (data && ![...data.types].includes("Files")) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    },
    true,
  );
}

if (process.isMainFrame) {
  let hear: ((text: string) => void) | null = null;
  ipcRenderer.on("plugin:text", (_e, text: unknown) => hear?.(String(text)));
  // more than the window can take is stopped on this side: what was sent waits in the main process,
  // which ends the page when it hears of it
  const rate = new Rate();
  let over = false;
  contextBridge.exposeInMainWorld("skPlugin", {
    post: (text: unknown) => {
      if (over) return;
      const s = String(text);
      if ((over = rate.over(s.length))) ipcRenderer.send("plugin:flood");
      else ipcRenderer.send("plugin:post", s);
    },
    listen: (f: (text: string) => void) => {
      hear ??= f; // once: the bridge, before anything of the page's runs
    },
  });
}
webFrame.executeJavaScript(bridge).catch((err: unknown) => console.error("SpaceKnife:", err));
