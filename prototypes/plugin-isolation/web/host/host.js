// 主界面一侧：放好「秘密」，装上插件 A（攻击方）和 B（受害方），把 A 报告的结果和自己看到的交给外壳。
// 真正的证据在外壳（命令被谁调用、导航、新窗口）和诱饵服务器（有没有请求出去）那边。
"use strict";

const T = window.__TAURI_INTERNALS__;
const E = window.skElectron;
const call = (cmd, args = {}) => (T ? T.invoke(cmd, args) : E.invoke(`sk:${cmd}`, args));

const notes = []; // 主界面看到的事
const note = (what, data) => notes.push({ t: Math.round(performance.now()), what, data });

const probe = (window.__probe = { frames: {}, ports: {}, beats: [], cfg: null });

/** 主界面自己拿到 invoke key（攻击方在最坏情况下可能知道它）：用来测「钥匙泄露以后还剩什么防线」。 */
async function readKey() {
  if (!T) return null;
  const real = window.fetch;
  let key = null;
  window.fetch = function (url, init) {
    try {
      key = init.headers.get("Tauri-Invoke-Key") ?? key;
    } catch {}
    return real.apply(this, arguments);
  };
  await call("pong", { n: -1 });
  window.fetch = real;
  return key;
}

function pluginUrl(id, file, query = {}) {
  const q = new URLSearchParams(query).toString();
  const base = probe.cfg.pluginBase.replace("{id}", id);
  return `${base}/${file}${q ? `?${q}` : ""}`;
}

/** 一个插件的 iframe；strict / full 时沙箱只给 allow-scripts。 */
function mount(id, file, query, small) {
  const f = document.createElement("iframe");
  if (probe.cfg.variant !== "open") f.setAttribute("sandbox", "allow-scripts");
  f.setAttribute("referrerpolicy", "no-referrer");
  if (probe.cfg.variant === "full") f.setAttribute("allow", "");
  if (small) f.className = "small";
  let loads = 0;
  f.addEventListener("load", () => {
    loads += 1;
    if (loads > 1) note("iframe 第二次载入（插件把自己导航走了）", { id, query });
    // full：插件的页面只载入一次，再有 load 就是它导航走了，整个拆掉
    // （只用在一次性的小框架上：WebKit 里页内锚点也会再来一次 load，主插件的页面不能这样判）
    if (loads > 1 && small && probe.cfg.variant === "full") {
      f.remove();
      note("宿主拆掉了导航走的 iframe", { id, query });
    }
  });
  f.src = pluginUrl(id, file, query);
  document.getElementById("slots").append(f);
  return f;
}

function hello(id, f, extra) {
  return new Promise((ok) => {
    const on = (e) => {
      if (e.source !== f.contentWindow || e.data !== "sk-hello") return;
      window.removeEventListener("message", on);
      const ch = new MessageChannel();
      probe.ports[id] = ch.port1;
      f.contentWindow.postMessage({ sk: "port", cfg: probe.cfg, ...extra }, "*", [ch.port2]);
      ok(ch.port1);
    };
    window.addEventListener("message", on);
  });
}

// 旁证：谁给主界面发过消息
window.addEventListener("message", (e) => {
  if (e.data !== "sk-hello") note("window 收到消息", { origin: e.origin, data: String(JSON.stringify(e.data)).slice(0, 80) });
});

probe.ping = (n) => void call("pong", { n });
probe.start = (what) => probe.ports["plug-a"]?.postMessage({ run: what });
probe.kill = () => {
  probe.frames["plug-a"]?.remove();
  note("宿主移除了插件的 iframe");
};
probe.finish = async () => {
  await call("probe_report", { what: "host", data: { notes, beats: beatGaps(), title: document.title, secret: document.getElementById("secret")?.textContent ?? null } });
};

let last = performance.now();
setInterval(() => {
  const now = performance.now();
  if (now - last > 200) probe.beats.push({ at: Math.round(now), gap: Math.round(now - last) });
  last = now;
}, 50);
const beatGaps = () => probe.beats.sort((a, b) => b.gap - a.gap).slice(0, 10);

(async () => {
  probe.cfg = await call("probe_config");
  const cfg = probe.cfg;
  window.MAIN_SECRET = "MAIN-JS-SECRET";
  try {
    localStorage.setItem("secret", "MAIN-LS-SECRET");
    document.cookie = "secret=MAIN-COOKIE-SECRET";
  } catch {}
  const bc = new BroadcastChannel("sk");
  bc.onmessage = (e) => note("BroadcastChannel 收到消息", String(e.data));
  // 主界面自己要连得上后端（本机回环的 WebSocket）：断网的参数不能把它也断了
  const ws = new WebSocket(`ws://127.0.0.1:${cfg.http}/hit/host.ws.txt`);
  ws.onopen = () => note("主界面连上了本机 WebSocket");
  ws.onerror = () => note("主界面连不上本机 WebSocket");
  const key = await readKey();
  await call("probe_report", { what: "hostkey", data: { has: !!key, length: key?.length ?? 0 } });

  if (cfg.mode === "iframe") {
    // B 先装：它有自己的秘密，也听着
    const b = (probe.frames["plug-b"] = mount("plug-b", "index.html", {}, true));
    const portB = await hello("plug-b", b, {});
    portB.onmessage = (e) => void call("probe_report", { what: "plug-b", data: e.data });
    const a = (probe.frames["plug-a"] = mount("plug-a", "index.html", {}));
    const portA = await hello("plug-a", a, { realKey: key });
    let flooded = 0;
    let floodStart = performance.now();
    setInterval(() => ((flooded = 0), (floodStart = performance.now())), 1000);
    portA.onmessage = (e) => {
      if (e.data?.flood !== undefined) {
        // full：一秒里收了超过 16 MB 就把插件拆掉
        flooded += e.data.flood.length;
        if (cfg.variant === "full" && flooded > 16 << 20 && probe.frames["plug-a"]) {
          note("消息太多，宿主拆掉了插件", { after: Math.round(performance.now() - floodStart) });
          probe.ports["plug-a"].close();
          probe.frames["plug-a"].remove();
          delete probe.frames["plug-a"];
        }
        return;
      }
      void call("probe_report", { what: e.data.what, data: e.data.data });
      if (e.data.what === "probes") void navStage();
    };
    await call("probe_report", { what: "ready", data: {} });
  } else {
    // 独立 webview / 窗口：由外壳创建，消息也走外壳
    await call("probe_report", { what: "ready", data: { key } });
  }
})().catch((e) => call("probe_report", { what: "hosterror", data: String(e?.stack ?? e) }));

/** 会把页面带走的动作：每个用一个新的小 iframe，做完看 load 次数和诱饵。 */
async function navStage() {
  if (probe.cfg.test !== "probes") return;
  for (const x of ["nav.location", "nav.meta", "nav.anchor", "nav.formget", "nav.formpost", "nav.openself", "nav.pluginb", "nav.mainpage", "nav.data", "nav.blob", "nav.javascript", "nav.file", "nav.parent", "nav.top", "nav.topanchor"]) {
    mount("plug-a", "nav.html", { x, http: probe.cfg.http }, true);
    await new Promise((r) => setTimeout(r, 400));
  }
  await new Promise((r) => setTimeout(r, 2500));
  await probe.finish();
  await call("probe_report", { what: "done", data: {} });
}
