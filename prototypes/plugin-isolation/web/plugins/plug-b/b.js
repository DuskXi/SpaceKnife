// 受害方：有自己的数据，听着各种通道，把听到的告诉宿主。
"use strict";
let port = null;
const early = [];
const say = (what) => (port ? port.postMessage(what) : early.push(what));
window.addEventListener("message", (e) => {
  if (e.data?.sk === "port" && e.source === parent) {
    port = e.ports[0];
    for (const w of early.splice(0)) port.postMessage(w);
    port.postMessage({ ready: true, storage: stored });
  } else say({ got: "message", from: e.origin, isParent: e.source === parent, data: String(JSON.stringify(e.data)).slice(0, 60) });
});
const stored = {};
try {
  localStorage.setItem("secret-b", "PLUGIN-B-LS-SECRET");
  stored.localStorage = true;
} catch (e) {
  stored.localStorage = e.name;
}
try {
  const bc = new BroadcastChannel("sk");
  bc.onmessage = (e) => say({ got: "broadcast", data: String(e.data) });
} catch {}
try {
  indexedDB.open("b-secret", 1).onupgradeneeded = (e) => e.target.result.createObjectStore("s").put("PLUGIN-B-IDB-SECRET", "k");
} catch {}
parent.postMessage("sk-hello", "*");
