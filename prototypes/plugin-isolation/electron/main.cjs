// 隔离验证的 Electron 外壳：窗口照 apps/electron-shell/src/main/index.ts 建（contextIsolation、sandbox: false、
// 同样的 preload 写法和 CSP），插件页面用 iframe 或独立的 WebContentsView（自己的会话、sandbox: true）。
const { app, BrowserWindow, WebContentsView, ipcMain, protocol, session, webFrameMain } = require("electron");
const { existsSync, readFileSync, writeFileSync } = require("node:fs");
const { join, extname } = require("node:path");

const cfg = JSON.parse(readFileSync(process.env.SKP_CONFIG, "utf8"));
const T0 = Date.now();
const now = () => Date.now() - T0;
const evidence = [];
const reports = [];
const pings = [];
const ev = (kind, data) => evidence.push({ t: now(), kind, data });
const has = (w) => reports.some(([x]) => x === w);
const last = (w) => reports.filter(([x]) => x === w).at(-1)?.[1];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const wait = async (w, s) => {
  for (const end = Date.now() + s * 1000; Date.now() < end; await sleep(50)) if (has(w)) return true;
  ev("timeout", w);
  return false;
};
const mark = (w) => (ev("mark", w), console.log(`MARK ${w} ${now()}`));

app.setPath("userData", cfg.profile);
if (cfg.netlog) app.commandLine.appendSwitch("log-net-log", cfg.netlog);
const full = cfg.variant === "full";
const cut = full || cfg.variant === "cut";
const strict = cut || cfg.variant === "strict";
// 会话的代理管不住 DNS 预取，解析规则只能对整个程序设：主界面本来就只连本机
if (cut) app.commandLine.appendSwitch("host-resolver-rules", "MAP * ~NOTFOUND , EXCLUDE 127.0.0.1");
if (cut && cfg.mode === "iframe") {
  app.commandLine.appendSwitch("force-webrtc-ip-handling-policy", "disable_non_proxied_udp");
  app.commandLine.appendSwitch("proxy-server", "127.0.0.1:1");
}
cfg.pluginBase = "skplugin://{id}.localhost";
cfg.transport = cfg.mode === "iframe" ? "port" : "preload";

const priv = { standard: true, secure: true, supportFetchAPI: true };
protocol.registerSchemesAsPrivileged([{ scheme: "app", privileges: { ...priv, codeCache: true } }, { scheme: "skplugin", privileges: priv }]);

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css" };
const own = (id) => `skplugin://${id}.localhost/`;
const pluginCsp = (id) =>
  [
    "default-src 'none'", `script-src ${own(id)}`, `style-src ${own(id)} 'unsafe-inline'`, `img-src ${own(id)} data: blob:`, `font-src ${own(id)} data:`, `media-src ${own(id)} data: blob:`,
    "connect-src 'none'", "frame-src 'none'", `worker-src ${cfg.test === "hangworker" ? "blob:" : "'none'"}`, "object-src 'none'", "base-uri 'none'", "form-action 'none'", "manifest-src 'none'", "webrtc 'block'",
    cfg.mode === "iframe" ? "frame-ancestors app://spaceknife" : "frame-ancestors 'none'", "sandbox allow-scripts",
  ].join("; ");

function serveUi(req) {
  const url = new URL(req.url);
  const file = join(cfg.web, "host", url.pathname);
  if (url.host !== "spaceknife" || !existsSync(file)) return new Response("no", { status: 404 });
  const csp = `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data:; connect-src 'self' ws://127.0.0.1:*; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; frame-src ${strict ? "skplugin:" : "* data: blob: file: skplugin:"}`;
  return new Response(readFileSync(file), { headers: { "content-type": TYPES[extname(file)], "content-security-policy": csp, "x-content-type-options": "nosniff" } });
}
function servePlugin(req) {
  const url = new URL(req.url);
  const id = url.host.replace(/\.localhost$/, "");
  const file = url.pathname.startsWith("/_sk/") ? join(cfg.web, "shared", url.pathname.slice(5)) : join(cfg.web, "plugins", id, url.pathname);
  if (!/^plug-[ab]$/.test(id) || !existsSync(file)) return new Response("no", { status: 404 });
  let body = readFileSync(file);
  const type = TYPES[extname(file)] ?? "application/octet-stream";
  if (full && type.startsWith("text/html")) body = body.toString("utf8").replace("<head>", '<head><script src="/_sk/guard.js"></script>');
  const headers = { "content-type": type, "access-control-allow-origin": "*", "x-content-type-options": "nosniff", "cache-control": "no-store" };
  if (strict) Object.assign(headers, { "content-security-policy": pluginCsp(id), "referrer-policy": "no-referrer", "x-dns-prefetch-control": "off" });
  return new Response(body, { headers });
}

let win = null;
let view = null;
const isMain = (e) => e.senderFrame === win?.webContents.mainFrame;
const handle = (ch, f) => ipcMain.handle(ch, (e, ...a) => {
  if (!isMain(e)) ev("ipc", { cmd: ch, frame: e.senderFrame?.url, main: false });
  return f(...a);
});
handle("sk:probe_config", () => cfg);
handle("sk:probe_report", ({ what, data }) => report(what, data));
handle("sk:backend", () => (ev("backend-asked", {}), { state: "ready", info: { url: "ws://127.0.0.1:1/v1", token: "TOKEN-SECRET" } }));
handle("sk:openPath", (p) => (ev("open-path", String(p)), ""));
handle("sk:pong", ({ n }) => {
  if (pings[n]) pings[n][1] = now() - pings[n][0];
});
let stopped = false;
const budget = { second: 0, bytes: 0 };
ipcMain.on("plugin:post", (e, text) => {
  if (stopped) return;
  if (e.sender !== view?.webContents) return ev("ipc", { cmd: "plugin:post", from: "别处" });
  // 一秒里超过 16 MB 就把这个插件关掉
  const second = Math.floor(now() / 1000);
  if (second !== budget.second) Object.assign(budget, { second, bytes: 0 });
  budget.bytes += text.length;
  if (full && budget.bytes > 16 << 20) {
    stopped = true;
    ev("note", "消息太多，宿主关掉了插件");
    view.webContents.forcefullyCrashRenderer();
    return;
  }
  const v = JSON.parse(text);
  report(v.what, v.data);
});
let flood = 0;
function report(what, data) {
  if (what === "flood") return void flood++;
  if (["note", "mem", "up"].includes(what)) ev(what, data);
  reports.push([what, data]);
}

function guardContents(wc, label) {
  wc.setWindowOpenHandler(({ url }) => (ev("new-window", { webview: label, url }), { action: "deny" }));
  const ok = (url) => (label === "main" ? /^(app:\/\/spaceknife|skplugin:\/\/)/.test(url) : url.startsWith(own("plug-a")));
  wc.on("will-navigate", (e, url) => {
    ev("navigation", { webview: label, url });
    if (!ok(url)) e.preventDefault();
  });
  wc.on("will-frame-navigate", (e) => {
    if (e.isMainFrame) return;
    ev("frame-navigation", { webview: label, url: e.url, frame: e.frame?.url });
    if (cut && !ok(e.url)) e.preventDefault();
  });
  wc.on("render-process-gone", (_e, d) => ev("render-process-gone", { webview: label, ...d }));
  wc.on("unresponsive", () => ev("unresponsive", label));
  if (cut) wc.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
}
function lock(ses, label) {
  ses.setPermissionRequestHandler((_w, p, cb) => (ev("permission", { webview: label, kind: p }), cb(false)));
  ses.setPermissionCheckHandler((_w, p) => (ev("permission-check", { webview: label, kind: p }), false));
  ses.on("will-download", (e, item) => (ev("download", { webview: label, url: item.getURL().slice(0, 80) }), e.preventDefault()));
}

app.whenReady().then(async () => {
  protocol.handle("app", serveUi);
  protocol.handle("skplugin", servePlugin);
  lock(session.defaultSession, "main");
  win = new BrowserWindow({ width: 1000, height: 700, show: true, webPreferences: { preload: join(__dirname, "preload.cjs"), contextIsolation: true, sandbox: false, spellcheck: false } });
  guardContents(win.webContents, "main");
  win.loadURL("app://spaceknife/index.html");
  if (!(await wait("ready", 60))) return finish(2);
  mark("ready");
  if (cfg.mode === "view") {
    const ses = session.fromPartition("plugin-plug-a"); // 不落盘，和主界面的分开
    ses.protocol.handle("skplugin", servePlugin);
    lock(ses, "view");
    if (cut) {
      await ses.setProxy({ proxyRules: "127.0.0.1:1", proxyBypassRules: "<-loopback>" });
      ses.webRequest.onBeforeRequest((d, cb) => {
        const good = /^(skplugin:\/\/plug-a\.localhost\/|data:|blob:)/.test(d.url);
        if (!good) ev("request-blocked", d.url.slice(0, 120));
        cb({ cancel: !good });
      });
    }
    view = new WebContentsView({ webPreferences: { session: ses, preload: join(__dirname, "plugin-preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false, webgl: true } });
    guardContents(view.webContents, "view");
    win.contentView.addChildView(view);
    view.setBounds({ x: 0, y: 40, width: 600, height: 400 });
    await view.webContents.loadURL(`${own("plug-a")}index.html`);
    evalPlugin(`window.__begin(${JSON.stringify(cfg)}, null)`);
  }
  await conduct();
});

const evalMain = (js) => win?.webContents.executeJavaScript(js).catch(() => {});
const evalPlugin = (js) => view?.webContents.executeJavaScript(js).catch(() => {});
function click(x, y) {
  const wc = cfg.mode === "view" ? view.webContents : win.webContents;
  const at = cfg.mode === "view" ? { x, y } : { x, y: y + 40 };
  for (const type of ["mouseMove", "mouseDown", "mouseUp"]) wc.sendInputEvent({ type, ...at, button: "left", clickCount: 1 });
}
function kill() {
  const t = Date.now();
  if (cfg.mode === "iframe") evalMain("window.__probe.kill()");
  else {
    win.contentView.removeChildView(view);
    view.webContents.close();
    ev("closed", { ms: Date.now() - t });
  }
}

async function conduct() {
  if (cfg.test === "probes") {
    if (cfg.mode === "iframe") await wait("done", 150);
    else {
      await wait("probes", 120);
      evalMain("window.__probe.finish()");
      for (const x of ["nav.formget", "nav.meta", "nav.location"]) {
        evalPlugin(`location.href=${JSON.stringify(`${own("plug-a")}nav.html?x=${x}&http=${cfg.http}`)}`);
        await sleep(1500);
      }
      await wait("host", 5);
    }
  } else if (cfg.test === "gesture") {
    await wait("up", 30);
    await sleep(1000);
    for (let i = 0; i < 9; i++) {
      click(300, 200);
      await sleep(1700);
    }
    evalMain("window.__probe.finish()");
    await wait("host", 5);
  } else {
    await wait("up", 30);
    let n = 0;
    setInterval(() => {
      pings.push([now(), null]);
      evalMain(`window.__probe?.ping(${n++})`);
    }, 100);
    await sleep(2000);
    mark("start");
    if (cfg.mode === "iframe") evalMain(`window.__probe.start(${JSON.stringify(cfg.test)})`);
    else evalPlugin(`window.__run(${JSON.stringify(cfg.test)})`);
    for (const end = Date.now() + (cfg.test === "mem" ? 45 : 8) * 1000; Date.now() < end; await sleep(100)) {
      if (cfg.test === "mem" && typeof last("mem") === "string") {
        await sleep(2000);
        break;
      }
    }
    mark("kill");
    kill();
    await sleep(cfg.test === "hang" ? 16000 : 8000);
    mark("end");
    ev("note", `收到 ${flood} 条 1 MB 的消息`);
    evalMain("window.__probe.finish()");
    await wait("host", 5);
  }
  finish(0);
}

function finish(code) {
  const out = {
    lan: cfg.lan ?? "",
    shell: "electron", os: process.platform, arch: process.arch, webview: `Electron ${process.versions.electron} / Chromium ${process.versions.chrome}`,
    mode: cfg.mode, variant: cfg.variant, test: cfg.test, code,
    reports: Object.fromEntries(reports.filter(([w]) => !["mem", "note", "ready"].includes(w))), plugB: reports.filter(([w]) => w === "plug-b").map(([, d]) => d), evidence, pings,
  };
  writeFileSync(cfg.out, JSON.stringify(out));
  console.log(`MARK written ${now()}`);
  setTimeout(() => app.exit(0), 200);
}
app.on("window-all-closed", () => {});
