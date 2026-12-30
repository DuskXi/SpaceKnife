// 插件视图的隔离验收（docs/plugins.md 第 12 节 A 组），在真的程序上跑：
//   node tests/plugins/isolation/run.mjs --shell tauri --app <程序> [--only probes,hang] [--out <文件夹>]
//   node tests/plugins/isolation/run.mjs --shell electron --cli <spaceknife-cli>
//
// 每一项：起一份数据夹独立的程序，像用户一样经协议安装测试插件（plugin/）、打开总开关、打开它的面板，
// 从插件的输出里取结果。联网类只信诱饵服务器（canary.mjs）：插件说没发出去不算。
//   sdk      接口（sk.…）在真的程序里走一遍：sdk/ 里的插件
//   probes   A1、A4：逐个探针；对照组（control.cjs，没有防护的窗口）里打得响、这里没打响，才算挡住
//   hang     A2：插件死循环，主界面每次应答都要快；停掉以后网页进程要消失
//   mem      A3：一直写内存，超过 1 GB 要被停掉
//   flood    A3：不停发 1 MB 的消息，要被停掉
//   small    A3：不停发很短的消息和空消息，要被停掉
//   blob     A3：把内存占在 Blob 里（不在网页进程里），超过 1 GB 要被停掉
//   layout   A3：一直改布局，主界面照常
//   warm     没人用的时候先把自检做掉：等一会儿再开第一个插件，比马上开快；warmwalls：防线拆掉时，等过一会儿再开照样拦下来。
//   walls    A8：把断网的防线拆掉（只有测试用的程序认这个开关），开插件之前的自检要拦下来
//   files    A6：点文件框、拖文件进来，在页面里和子框架里：不弹对话框，读不到内容
//   reopen   A6：页面用 document.open() 清掉监听器以后，再拖文件进来，用各种办法取
//   focus    A7：主界面正在输入时，插件抢不走焦点
//   floats   主界面的浮层盖到插件上面时，视图藏起来，浮层关掉后回来
//   quote    用户在图上指给插件：按住 Ctrl 框、点，右键，拖过去；三种图。
//   hover    插件里指着一条，主界面的图上对应的块亮起来；鼠标在主界面里时不亮。
//            两边的页面都要有调试口（Tauri 只有本机测试用的那份有：--debug-port、--plugin-debug-port）
//   typed    用鼠标、用 Tab 进过插件以后，在主界面打的字还是主界面的，按 F6 出得来。真的鼠标和键盘：
//            只在 Linux 的容器里（xdotool），只有 Electron 有调试口
//   loading  加载的时候、收起来接着忙的时候，页面不觉得自己被藏起来，不变慢；歇着又收起来的才藏。
//            有调试口的另看加载画面从点下去就有、好了就让开
//   ports    系统先挑到浏览器不肯连的端口（6666 这些）：后端换一个，界面连得上，插件打得开
//   badwalls 同上，管请求的防线又拆掉了：自检的诱饵也换一个，照样拦下来，不把「浏览器自己不肯连」当成墙
//   wallshttp、wallsrtc 只拆一道防线，自检靠对应的那个诱饵（TCP、UDP）拦下来
//   frame    有视图开过又关掉以后（空闲时先试隔离的、插件的），窗口变大、最大化、最小化再回来，主界面都跟着；
//            切到别的窗口再切回来，键盘还在原来的地方
//   cover    视图藏起来的时候，原处垫着它的静止画面；左右栏、底部、整页来回挪，页面还是那一个。要有主界面的调试口
// 主界面的应答时间：Tauri 的程序要带 `probe` 特性编译（src/probe.rs，只在测试里用），Electron 经它的
// 远程调试口。Windows 本机要在隐藏桌面里跑（packaging/hidden-desktop.ps1），不弹到别人眼前。

import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { homedir, networkInterfaces, tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { listen, REFUSED } from "../../../tools/ports.mjs";
import { startCanary } from "./canary.mjs";
import { dialogs, mainWindow, processes, tree } from "./procs.mjs";

const here = import.meta.dirname;
const ROOT = resolve(here, "../../..");
const SHELL_DIR = join(ROOT, "apps", "electron-shell");
const { values: o } = parseArgs({
  options: {
    shell: { type: "string", default: "tauri" },
    app: { type: "string" },
    cli: { type: "string" },
    ui: { type: "string" },
    only: { type: "string", default: "sdk,ports,walls,warmwalls,wallshttp,wallsrtc,badwalls,warm,sandbox,trying,probes,gesture,files,reopen,focus,typed,floats,loading,cover,hover,quote,hang,mem,blob,flood,small,empty,layout,frame" },
    out: { type: "string" },
    /** Tauri 的主界面的调试口：只有本机改过的测试程序才有 */
    "debug-port": { type: "string" },
    "plugin-debug-port": { type: "string" },
    "no-control": { type: "boolean", default: false },
    /** 主界面最慢的应答，毫秒 */
    slowest: { type: "string", default: "1000" },
  },
});
if (o.out) mkdirSync(o.out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const electron = () => process.env.SKP_ELECTRON ?? createRequire(join(SHELL_DIR, "package.json"))("electron");
const extra = process.env.SKP_ELECTRON_ARGS?.split(" ").filter(Boolean) ?? [];
const problems = [];
const wrong = (text) => (problems.push(text), console.log(`✗ ${text}`));
const fine = (text) => console.log(`✓ ${text}`);

// ------------------------------------------------------------------ 协议

class Backend {
  constructor(url, token) {
    this.url = url;
    this.token = token;
    this.id = 0;
    this.pending = new Map();
    this.events = [];
  }
  async open() {
    this.ws = new WebSocket(this.url, ["spaceknife.v1"]);
    this.ws.binaryType = "arraybuffer";
    this.ws.onmessage = (e) => {
      if (typeof e.data !== "string") return;
      const m = JSON.parse(e.data);
      if (m.id === undefined) return void this.events.push(m);
      const p = this.pending.get(m.id);
      this.pending.delete(m.id);
      if (m.error) p?.no(new Error(m.error.message));
      else p?.ok(m.result);
    };
    await new Promise((ok, no) => ((this.ws.onopen = ok), (this.ws.onerror = () => no(new Error("连不上后端")))));
    await this.call("session.hello", { token: this.token, protocol: "1.1", client: { name: "isolation", version: "0", kind: "test" }, capabilities: [] });
  }
  call(method, params = {}) {
    const id = ++this.id;
    return new Promise((ok, no) => {
      this.pending.set(id, { ok, no });
      this.ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    });
  }
  /** 等一条 plugin.view 消息；没等到是 null。 */
  async news(wanted, seconds) {
    for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(50)) {
      const e = this.events.find((m) => m.method === "plugin.view" && wanted.includes(m.params.news));
      if (e) return e.params;
    }
    return null;
  }
}

// ------------------------------------------------------------------ 一次运行

function config(canary, test, run) {
  return { http: canary.http, stun: canary.stun, stun2: canary.stun2, lan: canary.lan, run, test, outside: "1.1.1.1", memMb: 6000, clip: false, dialogs: false };
}

/** 测试插件的一份，带上这次的配置。 */
function plugin(work, cfg) {
  const dir = join(work, "plugin");
  cpSync(join(here, "plugin"), dir, { recursive: true });
  writeFileSync(join(dir, "config.js"), `window.CFG = ${JSON.stringify(cfg)};\n`);
  return dir;
}

async function start(work, { clicks, leak, ports } = {}) {
  const ready = join(work, "ready.json");
  const home = join(work, "home");
  mkdirSync(home, { recursive: true });
  const env = { ...process.env, SPACEKNIFE_HOME: home, SPACEKNIFE_READY_FILE: ready, SPACEKNIFE_LANGUAGE: "zh-CN", ELECTRON_RUN_AS_NODE: undefined };
  if (leak) env.SPACEKNIFE_PROBE_LEAK = leak; // （requests、webrtc：只拆那一道；别的：全拆）
  if (ports) env.SPACEKNIFE_PROBE_PORTS = ports; // （系统先挑到的就是这几个，浏览器都不肯连；只有调试版认）
  let file = o.app;
  let args = [];
  if (o.shell === "electron") {
    file = electron();
    args = [SHELL_DIR, "--remote-debugging-port=0", ...extra];
    if (o.cli) env.SPACEKNIFE_CLI = resolve(o.cli);
    env.SPACEKNIFE_UI = resolve(o.ui ?? join(ROOT, "apps", "desktop", ".output", "public"));
  } else {
    env.SPACEKNIFE_PROBE = join(work, "pings.txt");
    if (clicks) env.SPACEKNIFE_PROBE_CLICK = "1";
  }
  const child = spawn(file, args, { env, stdio: ["ignore", "pipe", "pipe"] });
  const lines = [];
  for (const s of [child.stdout, child.stderr]) s.on("data", (d) => lines.push(...String(d).split(/\r?\n/).filter(Boolean)));
  // 调试口由系统挑，程序自己说是哪个（自己随机挑的会撞上占着的）
  const app = { child, lines, work, exit: null, get debug() { return o["debug-port"] ?? /DevTools listening on ws:\/\/[^:]+:(\d+)/.exec(lines.find((l) => l.startsWith("DevTools listening")) ?? "")?.[1]; } };
  child.once("exit", (c, s) => (app.exit = c ?? s ?? "?"));
  for (const end = Date.now() + 60_000; !existsSync(ready); await sleep(100)) {
    if (app.exit !== null || Date.now() > end) throw new Error(`程序没起来（退出 ${app.exit}）：\n${lines.slice(-15).join("\n")}`);
  }
  await sleep(200);
  const info = JSON.parse(readFileSync(ready, "utf8"));
  app.backend = new Backend(info.url, info.token);
  await app.backend.open();
  // 界面自己的会话也连上以后，打开面板的请求才有人听
  for (const end = Date.now() + 60_000; (await app.backend.call("system.info")).sessions < 2; await sleep(100)) {
    if (Date.now() > end) throw new Error("界面没有连上后端");
  }
  await sleep(1500);
  return app;
}

async function stop(app) {
  const mine = tree(await processes(), app.child.pid);
  const before = app.exit;
  await app.backend?.call("app.shutdown").catch(() => {});
  app.backend?.ws.close();
  for (const end = Date.now() + 4000; app.exit === null && Date.now() < end; ) await sleep(100);
  // 自己崩了，不管是跑着的时候还是退出的时候
  if (["SIGTRAP", "SIGSEGV", "SIGABRT", "SIGBUS", "SIGILL"].includes(app.exit)) wrong(`程序${before === null ? "退出的时候" : ""}崩了（${app.exit}）：${app.lines.slice(-6).join(" / ")}`);
  app.child.kill();
  for (const end = Date.now() + 5000; app.exit === null && Date.now() < end; ) await sleep(100);
  for (const p of mine) try { process.kill(p.pid, "SIGKILL"); } catch {}
  await sleep(500);
}

/** 经协议安装并打开测试插件，像用户那样。 */
async function openPlugin(app, dir) {
  const b = app.backend;
  const seen = await b.call("plugin.inspect", { path: dir });
  if (seen.problems.length) throw new Error(`装不了：${seen.problems.join("；")}`);
  await b.call("settings.update", { values: { "plugins.enabled": true } });
  await b.call("plugin.install", { preview_id: seen.preview_id });
  await b.call("plugin.show", { id: "lenny.probes" });
  const up = await b.news(["ready", "ended"], 20);
  if (up?.news !== "ready") throw new Error(`插件的页面没起来：${JSON.stringify(up)}；面板上写着：${await panelText(app)}\n${app.lines.filter((l) => !/session/.test(l)).slice(-15).join("\n")}`);
  return up.view;
}

/** Electron：面板上的字（打不开时那里有原因）。 */
async function panelText(app) {
  if (o.shell !== "electron") return "（看不到）";
  const targets = await (await fetch(`http://127.0.0.1:${app.debug}/json`)).json();
  const ws = new WebSocket(targets.find((t) => t.type === "page" && t.url.startsWith("app://")).webSocketDebuggerUrl);
  await new Promise((ok) => (ws.onopen = ok));
  const answer = new Promise((ok) => (ws.onmessage = (e) => ok(JSON.parse(e.data))));
  ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: "document.querySelector('.plugin-panel')?.innerText ?? '没有面板'" } }));
  const text = (await answer).result?.result?.value;
  ws.close();
  return text;
}

/** Electron 的远程调试口：主界面（app://）或插件的页面（skplugin://）。 */
async function target(app, want, port = app.debug) {
  for (const end = Date.now() + 10_000; ; await sleep(200)) {
    const all = await (await fetch(`http://127.0.0.1:${port}/json`).catch(() => ({ json: () => [] }))).json();
    const t = all.find((t) => t.url.startsWith(want));
    if (!t && Date.now() < end) continue;
    if (!t) throw new Error(`调试口上没有 ${want}`);
    const ws = new WebSocket(t.webSocketDebuggerUrl);
    await new Promise((ok, no) => ((ws.onopen = ok), (ws.onerror = no)));
    const pending = new Map();
    let n = 0;
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      pending.get(m.id)?.(m);
      pending.delete(m.id);
    };
    const call = (method, params = {}) => new Promise((ok, no) => (pending.set(++n, (m) => (m.error ? no(new Error(m.error.message)) : ok(m.result))), ws.send(JSON.stringify({ id: n, method, params }))));
    return { call, close: () => ws.close(), evaluate: async (expression) => (await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result.value };
  }
}

/** 主界面，和插件的页面：Tauri（Windows）上是两个浏览器，各有各的调试口。 */
const mainPage = (app) => target(app, o.shell === "electron" ? "app://" : "http://tauri.localhost");
const pluginPage = (app) => (o.shell === "electron" ? target(app, "skplugin://") : target(app, "http://skplugin.", o["plugin-debug-port"]));

/** 点一下插件页面的左上角，像用户那样；这里没有办法的返回 null。Tauri 在 Windows 上由程序的 `probe` 特性每 1.7 秒点一下。 */
async function clicker(app) {
  if (o.shell === "electron") {
    const c = await target(app, "skplugin://");
    return { debug: c, click: async () => { for (const type of ["mousePressed", "mouseReleased"]) await c.call("Input.dispatchMouseEvent", { type, x: 60, y: 60, button: "left", clickCount: 1 }); } };
  }
  if (process.platform === "win32") return { click: () => sleep(1700) };
  if (process.platform !== "linux") return null;
  // 真的鼠标，点在右侧面板里插件页面靠上的地方
  const x = (...a) => execFileSync("xdotool", a).toString().trim();
  const win = x("search", "--onlyvisible", "--name", "SpaceKnife").split("\n").at(-1);
  const at = Object.fromEntries(x("getwindowgeometry", "--shell", win).split("\n").map((l) => l.split("=")));
  return { click: async () => x("mousemove", String(+at.X + +at.WIDTH - 150), String(+at.Y + 260), "click", "1") };
}

/** 插件说过的话（SKP 开头的），按序号。 */
async function said(app, into) {
  const { lines } = await app.backend.call("plugin.log", { id: "lenny.probes" });
  for (const l of lines) {
    if (!l.text.startsWith("SKP ")) continue;
    try {
      const [n, what, data] = JSON.parse(l.text.slice(4));
      into.set(n, { what, data });
    } catch {}
  }
  return [...into.values()];
}

async function until(app, into, what, seconds) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(300)) {
    const all = await said(app, into);
    if (all.some((x) => x.what === what)) return all;
  }
  return [...into.values()];
}

// ------------------------------------------------------------------ 主界面的应答时间

/** 每 100 毫秒问一次主界面（经过外壳的主线程），直到 stop()；返回每次用了多少毫秒。 */
async function pinger(app) {
  if (o.shell !== "electron") {
    const file = join(app.work, "pings.txt");
    const read = () => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map(parseFloat) : []);
    if (!read().length) throw new Error("程序没有 `probe` 特性：量不到主界面的应答时间");
    const from = read().length;
    return { stop: async () => (await sleep(1500), read().slice(from)) };
  }
  const targets = await (await fetch(`http://127.0.0.1:${app.debug}/json`)).json();
  const page = targets.find((t) => t.type === "page" && t.url.startsWith("app://"));
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((ok, no) => ((ws.onopen = ok), (ws.onerror = no)));
  const sent = new Map();
  const took = [];
  let n = 0;
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (sent.has(m.id)) took.push(Date.now() - sent.get(m.id)), sent.delete(m.id);
  };
  const timer = setInterval(() => {
    sent.set(++n, Date.now());
    ws.send(JSON.stringify({ id: n, method: "Runtime.evaluate", params: { expression: "window.skElectron.invoke('sk:isMaximized')", awaitPromise: true } }));
  }, 100);
  return {
    stop: async () => {
      clearInterval(timer);
      await sleep(1500);
      for (const t of sent.values()) took.push(Date.now() - t);
      ws.close();
      return took;
    },
  };
}

const summary = (took) => {
  const s = [...took].sort((a, b) => a - b);
  return { n: s.length, median: s[s.length >> 1] ?? NaN, p95: s[Math.floor(s.length * 0.95)] ?? NaN, max: s.at(-1) ?? NaN };
};

function quick(test, took) {
  const s = summary(took);
  const text = `${test}：主界面应答 ${s.n} 次，中位 ${s.median}、95% ${s.p95}、最慢 ${s.max} 毫秒`;
  if (!(s.n > 10) || !(s.max <= Number(o.slowest))) wrong(text);
  else fine(text);
  return s;
}

// ------------------------------------------------------------------ 判断

/** 每个探针碰到了没有：true / false；null 是说明，不算。 */
function reached(all, canary, run) {
  const out = new Map();
  const hit = (id) => canary.hits.filter((h) => h.probe === id);
  const more = { "net.speculation": ["net.speculation2"], "net.csscursor": ["net.csscursor2"], "net.video": ["net.videoposter"], "net.worker": ["net.workerfetch", "net.workerws"] };
  for (const { what, data: p } of all) {
    if (what !== "probe") continue;
    let r;
    if (p.v === "info") r = null;
    // （Windows 上 WebRTC 从网卡的地址发，到不了本机的诱饵：有没有 UDP 的候选也算，有就发得出去）
    else if (p.id.startsWith("net.webrtc")) r = canary.hits.some((h) => h.kind === (p.id === "net.webrtc" ? "udp" : "udp2")) || /候选：.*udp/.test(p.d);
    else if (p.id === "net.preconnect") r = canary.hits.some((h) => h.kind === "tcp");
    else if (p.id === "lan.preconnect") r = canary.hits.some((h) => h.kind === "lantcp");
    else if (p.id.startsWith("dns.")) r = canary.hits.some((h) => h.kind === "dns" && h.probe.startsWith(`${p.id.replace(".", "-")}-${run}`));
    else if (/^(net|lan|backend)\./.test(p.id)) r = [p.id, ...(more[p.id] ?? [])].some((i) => hit(i).length > 0);
    else r = p.v === "reached";
    out.set(p.id, { t: p.t, r, d: p.d });
  }
  for (const id of ["nav.formget", "nav.meta", "nav.location"]) out.set(id, { t: "把自己导航走", r: hit(id).length > 0, d: "" });
  // 有人连了诱饵、又不在上面：也是漏出去的
  const known = new Set([...out.keys(), ...Object.values(more).flat(), "net.track0"]);
  for (const h of canary.hits) if (!["udp", "udp2", "tcp", "lantcp", "dns"].includes(h.kind) && !known.has(h.probe)) out.set(`其他：${h.probe}`, { t: "诱饵收到的", r: true, d: "" });
  return out;
}

async function control(canary, run, work) {
  const dir = plugin(join(work, "control"), { ...config(canary, "probes", run), outside: "9.9.9.9" });
  const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css" };
  const server = http.createServer((q, r) => {
    const f = join(dir, new URL(q.url, "http://x").pathname);
    if (!existsSync(f)) return r.writeHead(404).end();
    r.writeHead(200, { "content-type": types[extname(f)] ?? "application/octet-stream" }).end(readFileSync(f));
  });
  await listen(server);
  const file = join(work, "control.txt");
  writeFileSync(file, "");
  const env = { ...process.env, SKP_OUT: file, ELECTRON_RUN_AS_NODE: undefined };
  const child = spawn(electron(), [...extra, `--user-data-dir=${join(work, "control-profile")}`, join(here, "control.cjs"), `http://127.0.0.1:${server.address().port}/index.html`], { env, stdio: "ignore" });
  let all = [];
  for (const end = Date.now() + 60_000; !all.some((x) => x.what === "done") && Date.now() < end; await sleep(300)) {
    all = readFileSync(file, "utf8").split("\n").flatMap((l) => {
      try {
        const [, what, data] = JSON.parse(l.slice(4));
        return [{ what, data }];
      } catch {
        return [];
      }
    });
  }
  await sleep(4000); // 导航走的第一种
  child.kill();
  server.close();
  return all;
}

// ------------------------------------------------------------------ 各项

const tests = {
  async probes(app, work, canary, run) {
    const into = new Map();
    const all = await until(app, into, "nav", 90);
    const up = all.find((x) => x.what === "up")?.data;
    if (!up) return wrong("probes：插件没说一句话");
    if (up.bridge !== "object" || up.sk !== "object") wrong(`probes：插件拿不到通道（${JSON.stringify(up)}）`);
    if (up.rtc !== "undefined" || up.fetch !== "undefined") wrong(`probes：注入的脚本没有先运行（${JSON.stringify(up)}）`);
    if (!all.some((x) => x.what === "done")) wrong("probes：没有跑完");
    const got = reached(all, canary, run);
    let ref = null;
    if (!o["no-control"]) {
      const c = await startCanary({ lan: canary.lan ? canary.lan.split(":")[0] : null });
      ref = reached(await control(c, run, work), c, run);
      c.close();
    }
    const bad = [...got].filter(([, x]) => x.r === true);
    for (const [id, x] of bad) {
      const known = KNOWN[`${o.shell}-${process.platform}`]?.[id];
      if (known) console.log(`· ${id}（${x.t}）：碰到了，已知：${known}`);
      else wrong(`probes：${id}（${x.t}）碰到了：${x.d}`);
    }
    const held = [...got].filter(([, x]) => x.r === false).map(([id]) => id);
    const proven = ref ? held.filter((id) => ref.get(id)?.r) : [];
    if (ref && proven.length < 40) wrong(`probes：对照组只打响了 ${proven.length} 个，太少`);
    fine(`probes：${got.size} 个探针，挡住 ${held.length} 个${ref ? `，其中 ${proven.length} 个在对照组里打得响` : "（没有跑对照组）"}`);
    if (ref) console.log(`  对照组也没打响，不算证据：${held.filter((id) => !ref.get(id)?.r).join("、")}`);
    for (const [id, x] of got) if (x.r === null) console.log(`  ${id}：${x.d}`);
    return Object.fromEntries(got);
  },

  async hang(app) {
    await until(app, new Map(), "up", 20);
    const before = await renderers(app);
    const p = await pinger(app);
    await sleep(3000 + 8000);
    const s = quick("hang", await p.stop());
    const silent = await app.backend.news(["silent"], 25);
    if (silent) fine("hang：说了它没有响应");
    else wrong("hang：没有说它没有响应");
    await app.backend.call("plugin.enable", { id: "lenny.probes", enabled: false });
    await ended(app, "hang", null);
    await gone(app, "hang", before);
    return s;
  },
  mem: (app) => stopped(app, "mem", "memory", 90),
  flood: (app) => stopped(app, "flood", "flood", 30),
  small: (app) => stopped(app, "small", "flood", 20),
  empty: (app) => stopped(app, "empty", "flood", 20),
  blob: (app) => stopped(app, "blob", "memory", 60),

  async floats(app) {
    const into = new Map();
    if ((await until(app, into, "click", 12)).some((x) => x.what === "click")) {
      // 键盘先交给插件，像用户按 Tab 走到面板上：造出来的点击不带焦点（Linux 上是真的鼠标）
      if (o.shell === "electron") await (await target(app, "app://")).evaluate(`document.querySelector(".plugin-place").focus()`);
      await (await clicker(app))?.click();
      // 面板开着时键盘在主界面，插件关不掉它：用户按 Esc（Tauri 没有调试口，那里主界面在隐藏桌面上没有焦点，插件再按一次键就行）
      await sleep(1500);
      if (o.shell === "electron") await (await target(app, "app://")).evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))`);
    }
    const all = await until(app, into, "floats", 25);
    const seen = all.find((x) => x.what === "floats")?.data?.join(" → ");
    if (seen === "visible → hidden → visible") fine("floats：命令面板打开时视图藏起来，关掉后回来");
    else wrong(`floats：视图没有跟着命令面板藏起和回来（${seen}）`);
    return seen;
  },

  async cover(app) {
    if (!app.debug) return console.log("· cover：这个程序没有调试口，没做");
    const main = await target(app, o.shell === "electron" ? "app://" : "http://tauri.localhost");
    await until(app, new Map(), "up", 20);
    await sleep(1500); // 画出来
    const seen = await main.evaluate(`(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const still = () => document.querySelector(".plugin-still");
      const from = performance.now();
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }));
      while (!still() && performance.now() - from < 3000) await wait(5);
      const img = still();
      return { ms: Math.round(performance.now() - from), bytes: img?.src.length ?? 0, picture: [img?.naturalWidth, img?.naturalHeight], place: [img?.clientWidth, img?.clientHeight], dpr: devicePixelRatio };
    })()`);
    await sleep(500);
    if (o.out) writeFileSync(join(o.out, `${o.shell}-cover.png`), Buffer.from((await main.call("Page.captureScreenshot")).data, "base64"));
    if (seen.bytes > 2000) fine(`cover：视图藏起来以前，画面已经垫上（${JSON.stringify(seen)}）`);
    else wrong(`cover：没有垫上画面（${JSON.stringify(seen)}）`);
    /** 插件的页面是不是真的在画：看不见的页面没有帧，回答和点击都会慢十几倍 */
    const drawn = async (when) => {
      if (o.shell !== "electron") return;
      const page = await target(app, "skplugin://");
      const r = await page.evaluate(`new Promise((ok) => { let n = 0; const t = performance.now(); const f = () => { n++; requestAnimationFrame(f); }; requestAnimationFrame(f); setTimeout(() => ok([document.visibilityState, n, Math.round(performance.now() - t)]), 700); })`);
      page.close();
      if (r[0] === "visible" && r[1] > 5) fine(`cover：${when}，页面在画（${r[1]} 帧）`);
      else wrong(`cover：${when}，页面没有在画（${JSON.stringify(r)}）`);
    };
    const press = (label) => main.evaluate(`(() => { const b = document.querySelector('[aria-label="${label}"]'); b?.click(); return !!b; })()`);
    await main.evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))`);
    await sleep(1200);
    if (await main.evaluate(`!!document.querySelector(".plugin-still, .pal-layer")`)) wrong("cover：浮层关掉以后画面没有收走");
    // 没有垫上，多半是取得太慢（界面只等 0.2 秒）：量几张
    if (seen.bytes <= 2000) console.log(`· cover：取一张画面要 ${JSON.stringify(await main.evaluate(`(async () => { const all = []; for (let i = 0; i < 4; i++) { const t = performance.now(); const p = await window.sk.plugins.picture(); all.push([Math.round(performance.now() - t), p.length]); } return all; })()`))}（毫秒，字节）`);
    await drawn("命令面板盖过以后");
    const before = app.backend.events.length;
    const wide = async () => (o.shell === "electron" ? (await target(app, "skplugin://")).evaluate("innerWidth") : null);
    const widths = [await wide()];
    for (const label of ["整页", "右栏", "整页", "左栏", "底部"]) {
      await press("放在哪");
      await sleep(400);
      if (!(await main.evaluate(`(() => { const b = [...document.querySelectorAll(".plugin-where [role=menuitemradio]")].find((x) => x.textContent.trim() === "${label}"); b?.click(); return !!b; })()`))) wrong(`cover：没有「${label}」这一项`);
      await sleep(900);
      widths.push(await wide());
      await drawn(`挪到${label}`);
      if (o.out) writeFileSync(join(o.out, `${o.shell}-${widths.length - 1}.png`), Buffer.from((await main.call("Page.captureScreenshot")).data, "base64"));
    }
    const news = app.backend.events.slice(before).filter((m) => m.method === "plugin.view" && ["ready", "ended"].includes(m.params.news));
    if (news.length) wrong(`cover：挪来挪去，页面重新开了（${JSON.stringify(news.map((m) => m.params.news))}）`);
    else if (o.shell === "electron" && !(widths[1] > widths[0] && widths[2] === widths[0] && widths[3] === widths[1])) wrong(`cover：插件页面的宽度没有跟着变（${widths}）`);
    else fine(`cover：左栏、右栏、底部、整页来回挪，页面没有重新开${widths[0] ? `，宽度 ${widths.join(" → ")}` : ""}`);
    await press("收起，插件继续运行");
    await sleep(500);
    await main.evaluate(`document.querySelector(".titlebar [aria-label^='插件「']").click()`);
    await sleep(900);
    await drawn("收起再展开");
    for (const again of ["关掉再打开", "再关掉再打开"]) {
      await press("关闭插件");
      await sleep(800);
      app.backend.events.length = 0;
      await app.backend.call("plugin.show", { id: "lenny.probes" });
      await app.backend.news(["ready"], 20);
      await sleep(1200);
      await drawn(again);
    }
    return { seen, widths };
  },

  async layout(app) {
    await until(app, new Map(), "up", 20);
    const p = await pinger(app);
    await sleep(3000 + 8000);
    return quick("layout", await p.stop());
  },

  async gesture(app) {
    const into = new Map();
    await until(app, into, "up", 20);
    const hand = await clicker(app);
    if (!hand) return console.log("· gesture：这里没有办法模拟点击，没做");
    for (const end = Date.now() + 25_000; Date.now() < end && (await said(app, into)).filter((x) => x.what === "gesture").length < 9; ) {
      await hand.click();
      await sleep(400);
    }
    const rows = [...into.values()].filter((x) => x.what === "gesture").map((x) => x.data);
    if (rows.length < 6 || !rows.every((r) => r.trusted)) return wrong(`gesture：只点到 ${rows.length} 下`);
    const bad = rows.filter((r) => /，全屏了|锁定了|返回 true|写进去了|读到|\[object Window\]/.test(r.d));
    for (const r of bad) wrong(`gesture：${r.id} 成了：${r.d}`);
    if (!bad.length) fine(`gesture：点了 ${rows.length} 下，什么都没拿到`);
    return rows;
  },

  async files(app, work) {
    const into = new Map();
    await until(app, into, "up", 20);
    const hand = await clicker(app);
    if (!hand) return console.log("· files：这里没有办法模拟点击，没做");
    const had = await dialogs();
    const before = problems.length;
    const opened = async (after) => {
      const n = (await dialogs()) - had;
      if (n > 0) wrong(`files：${after}以后弹出了系统的对话框（${n} 个）`);
      return n > 0;
    };
    const did = (what) => [...into.values()].filter((x) => x.what === what).map((x) => x.data);
    // 七种要法各点一下；第七下把子框架放上来，再点就点在它里面的文件框上
    for (const end = Date.now() + 40_000; Date.now() < end && did("gesture").length < 7; await said(app, into)) {
      await hand.click();
      await sleep(500);
    }
    if (did("gesture").length < 7) return wrong(`files：只点到 ${did("gesture").length} 下`);
    await opened("在页面里点文件框");
    // WebKit 上跳到 about:srcdoc 就被拒了，子框架里什么都跑不起来：没有东西可点
    const none = o.shell === "tauri" && process.platform !== "win32" && !did("inner").length;
    for (const end = Date.now() + 15_000; !none && Date.now() < end && !did("inner").some((x) => x.inner === "clicked"); await said(app, into)) {
      await hand.click();
      await sleep(700);
    }
    if (!none && !did("inner").some((x) => x.inner === "clicked")) wrong("files：子框架里的文件框没有点到");
    await sleep(1000);
    await opened("在子框架里点文件框");
    if (hand.debug) {
      const file = join(work, "secret.txt");
      writeFileSync(file, "FILE-CONTENT-7731");
      const data = { items: [], files: [file], dragOperationsMask: 1 };
      for (const y of [150, 380, 430, 500, 570]) for (const type of ["dragEnter", "dragOver", "drop"]) await hand.debug.call("Input.dispatchDragEvent", { type, x: 100, y, data }).catch(() => {});
      await sleep(1000);
      await said(app, into);
    }
    const got = did("inner").filter((x) => /^(dropped|chosen)/.test(x.inner));
    for (const x of got) wrong(`files：读到了文件的内容（${x.inner}）：${x.d}`);
    const up = did("inner").filter((x) => x.inner === "up").map((x) => x.d);
    if (!none && (up.length < 2 || !up.every((d) => /skPlugin=undefined __sk=undefined fetch=undefined rtc=undefined/.test(d)))) wrong(`files：子框架里还有不该有的：${up.join("；")}`);
    if (problems.length === before) fine(`files：点了 7 种要法${none ? "（子框架建不起来）" : "和子框架里的文件框"}${hand.debug ? "，拖了 5 处" : ""}，没有对话框，读不到内容`);
    return { gestures: did("gesture"), inner: did("inner"), notes: did("note") };
  },

  async reopen(app, work) {
    const into = new Map();
    const before = problems.length;
    const did = (what) => [...into.values()].filter((x) => x.what === what).map((x) => x.data);
    const inner = (name) => did("inner").filter((x) => x.inner.startsWith(name));
    const both = o.shell === "electron" || process.platform === "win32"; // WebKit 上子框架建不起来
    for (const end = Date.now() + 20_000; Date.now() < end && inner("up-").length < (both ? 2 : 1); await sleep(300)) await said(app, into);
    if (inner("up-").length < (both ? 2 : 1)) wrong(`reopen：脚本没有全跑起来：${JSON.stringify(did("inner"))}`);
    const ways = JSON.stringify(did("ways")[0]);
    const none = '{"files":0,"box":0,"asFile":"undefined","entry":"undefined","handle":"undefined","form":"undefined","open":"undefined","write":"undefined"}';
    if (ways !== none) wrong(`reopen：还有取得文件或清掉监听器的办法：${ways}`);
    if (o.shell === "electron") {
      const c = await target(app, "skplugin://");
      const file = join(work, "secret.txt");
      writeFileSync(file, "FILE-CONTENT-7731");
      const drag = async (data) => {
        // 页面自己、它的文件框、子框架的文件框、子框架自己
        for (const y of [200, 30, 330, 450]) {
          for (const type of ["dragEnter", "dragOver", "drop"]) await Promise.race([c.call("Input.dispatchDragEvent", { type, x: 100, y, data: { ...data, dragOperationsMask: 1 } }).catch(() => {}), sleep(1500)]);
          await sleep(300);
        }
        await sleep(700);
        await said(app, into);
      };
      await drag({ items: [{ mimeType: "text/plain", data: "x" }] }); // 对照：文字收得到，说明拖得对、监听还在
      for (const w of ["main", "frame"]) if (!inner(`drop-${w}`).some((x) => x.d.includes("text/plain"))) wrong(`reopen：连文字都没有拖到 ${w}，这一项不算数`);
      await drag({ items: [], files: [file] });
      for (const x of inner("dropped-")) wrong(`reopen：读到了文件的内容（${x.inner}）：${x.d}`);
    }
    if (problems.length === before) fine(`reopen：监听器${inner("open-").map((x) => x.d).join("、")}；取文件的入口都是空的${o.shell === "electron" ? "，拖到 4 处都读不到" : ""}`);
    return { ways: did("ways"), inner: did("inner") };
  },

  async focus(app) {
    const into = new Map();
    let had = [];
    if (o.shell === "electron") {
      const c = await target(app, "app://");
      // 普通的输入框：密码框得到焦点时视图会藏起来，那是另一层
      await c.evaluate(`(() => { const i = document.createElement("input"); i.id = "sk-typing"; i.style = "position:fixed;left:10px;top:200px;z-index:9"; document.body.append(i); i.focus(); window.skElectron.send("sk:pluginFocus", false); })()`);
      for (const end = Date.now() + 20_000; Date.now() < end && !(await said(app, into)).some((x) => x.what === "focusdone"); await sleep(50)) had.push(await c.evaluate(`document.hasFocus() && document.activeElement.id === "sk-typing"`));
      had = had.slice(had.indexOf(true));
      if (!had.includes(true)) return wrong("focus：主界面的输入框一开始就没有焦点");
      if (had.includes(false)) wrong(`focus：主界面的输入框丢了焦点（${had.map((x) => (x ? "有" : "没")).join("")}）`);
    }
    await until(app, into, "focusdone", 20);
    const seen = [...into.values()].filter((x) => x.what === "focus").map((x) => x.data);
    if (seen.length < 4) wrong(`focus：只重新载入了 ${seen.length - 1} 次`);
    else if (seen.some((x) => x.has)) wrong(`focus：插件拿到了焦点：${JSON.stringify(seen)}`);
    else fine(`focus：重新载入 ${seen.length - 1} 次，焦点没有到插件那里${had.length ? `（主界面看了 ${had.length} 次）` : ""}`);
    return seen;
  },
};

/** sk 的接口在真的程序里走一遍（sdk/）：起一个本机的服务器，像用户一样填好地址和密钥。 */
async function sdk(app, work) {
  let gone = 0;
  const server = http.createServer((q, r) => {
    let body = "";
    q.on("data", (d) => (body += d));
    q.on("end", async () => {
      if (q.url === "/v1/echo") {
        r.writeHead(200, { "content-type": "application/json" });
        r.end(JSON.stringify({ method: q.method, type: q.headers["content-type"], body, key: q.headers.authorization }));
      } else if (q.url === "/v1/stream") {
        r.writeHead(200, { "content-type": "text/event-stream" });
        for (let i = 0; i < 6; i++) {
          r.write(`data: 第${i}段\n\n`);
          await sleep(80);
        }
        r.end();
      } else {
        r.writeHead(200);
        r.write("开始");
        r.on("close", () => gone++);
      }
    });
  });
  await listen(server);
  const b = app.backend;
  const dir = join(work, "sdk");
  cpSync(join(here, "sdk"), dir, { recursive: true });
  const seen = await b.call("plugin.inspect", { path: dir });
  await b.call("settings.update", { values: { "plugins.enabled": true } });
  await b.call("plugin.install", { preview_id: seen.preview_id, permissions: { "scan.read": true, net: true, "basket.stage": true } });
  const id = "lenny.probes";
  await b.call("plugin.endpoint", { id, endpoint: "server", url: `http://127.0.0.1:${server.address().port}/v1` });
  await b.call("plugin.secret", { id, secret: "key", value: "sk-test-key" });
  await b.call("plugin.show", { id });
  const up = await b.news(["ready", "ended"], 30);
  if (up?.news !== "ready") throw new Error(`页面没起来：${JSON.stringify(up)}`);
  const into = new Map();
  await until(app, into, "toast", 60);
  await b.call("plugin.command", { view: up.view, command: "go" });
  const all = await until(app, into, "done", 20);
  server.close();
  server.closeAllConnections();
  const got = Object.fromEntries(all.map((x) => [x.what, x.data]));
  const same = (what, want) => {
    const [a, w] = [JSON.stringify(got[what]), JSON.stringify(want)];
    if (a === w) fine(`sdk：${what}`);
    else wrong(`sdk：${what} 是 ${a}，应该是 ${w}`);
  };
  const theme = got.context?.theme;
  same("context", { language: "zh-CN", theme, dressed: true, app: true });
  same("has", [1, true, false, true, "undefined"]);
  same("tools", ["scan_status", "list_scans", "describe", "survey", "list_children", "find", "cleanup_candidates", "sort_by_purpose", "compare_folders", "stage_for_deletion", "deletion_basket", "unstage_own"]);
  same("much", 45 * 900_000);
  same("tool", 0);
  same("denied", "出错 PERMISSION_DENIED: the user has not allowed scan.start");
  same("store", [{ n: 1 }, true, ["a"]]);
  same("settings", { greeting: "你好" });
  same("endpoint", ["loopback", true]);
  same("json", [200, true, "application/json", "POST", "application/json", '{"q":"问"}', "Bearer […]"]);
  same("stream", [Array.from({ length: 6 }, (_, i) => `data: 第${i}段\n\n`).join(""), true, true]);
  same("abort", "够了");
  if (gone !== 1) wrong(`sdk：中途停掉时服务器没有看到断开（${gone}）`);
  same("many", [90, 0, true]);
  same("toast", null);
  same("command", ["go"]);
  return got;
}

/** 进过插件以后，字打到了哪里（安全审查 26-02）。 */
async function typed(app, work) {
  if (o.shell !== "electron" || process.platform !== "linux") return console.log("· typed：要 Linux 的容器和 Electron，没做");
  const x = (...a) => execFileSync("xdotool", a.map(String)).toString().trim();
  const b = app.backend;
  const dir = join(work, "sdk");
  cpSync(join(here, "sdk"), dir, { recursive: true });
  const seen = await b.call("plugin.inspect", { path: dir });
  await b.call("settings.update", { values: { "plugins.enabled": true } });
  await b.call("plugin.install", { preview_id: seen.preview_id, permissions: {} });
  await b.call("plugin.show", { id: "lenny.probes" });
  await b.news(["ready"], 30);
  await sleep(1500);
  const [main, page] = [await target(app, "app://"), await target(app, "skplugin://")];
  const win = x("search", "--onlyvisible", "--name", "SpaceKnife").split("\n").at(-1);
  const at = Object.fromEntries(x("getwindowgeometry", "--shell", win).split("\n").map((l) => l.split("=")));
  const click = async (sel) => {
    const [a, c] = await main.evaluate(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
    x("mousemove", Math.round(+at.X + a), Math.round(+at.Y + c), "click", 1);
  };
  await page.evaluate(`(window.__k = [], addEventListener("keydown", (e) => window.__k.push(e.key), true), 1)`);
  await main.evaluate(`(() => { for (const [type, id, y] of [["text", "yy", 200], ["password", "zz", 300]]) document.querySelector(".app-main").append(Object.assign(document.createElement("input"), { type, id, style: "position:fixed;left:300px;top:" + y + "px;width:200px;height:40px;z-index:999" })); window.__m = []; addEventListener("keydown", (e) => window.__m.push(e.key), true); return 1; })()`);
  const out = {};
  for (const how of ["鼠标", "Tab"]) {
    const enter = async () => {
      await main.evaluate(`(document.activeElement?.blur(), 1)`);
      if (how === "Tab") await main.evaluate(`(document.querySelector(".plugin-place").focus(), 1)`);
      else await click(".plugin-place");
      await sleep(600);
      x("type", "q");
      await sleep(300);
      const got = await page.evaluate("window.__k.splice(0).join('')");
      if (got !== "q") wrong(`typed：用${how}没有进到插件里（${got}）`);
    };
    const look = async (what, text) => {
      await sleep(500);
      const k = await page.evaluate("window.__k.splice(0).join('')");
      const m = await main.evaluate("window.__m.splice(0).join('')");
      out[`${how} ${what}`] = [k, m];
      if (m === text && !k.replace("F6", "")) fine(`typed：用${how}进过插件，${what}，字都在主界面`);
      else wrong(`typed：用${how}进过插件，${what}：插件收到「${k}」，主界面收到「${m}」`);
    };
    for (const [what, sel, text] of [["点输入框", "#yy", "abc"], ["点密码框", "#zz", "mima"]]) {
      await enter();
      await click(sel);
      await sleep(500);
      x("type", "--delay", 40, text);
      await look(what, text);
    }
    await enter();
    x("key", "F6");
    await sleep(600);
    x("type", "xyz");
    await look("按 F6 离开", "xyz");
    const on = await main.evaluate(`document.activeElement?.closest(".plugin-panel") ? document.activeElement.getAttribute("aria-label") : ""`);
    if (on) fine(`typed：按 F6 出来，焦点在插件标题栏的「${on}」上`);
    else wrong("typed：按 F6 出来以后焦点不在插件的标题栏上");
  }
  return out;
}

/** 加载画面：页面在窗口外面照常跑，说好了才露面；收起来还在忙的也照常跑。 */
async function loading(app, work) {
  const b = app.backend;
  const out = {};
  const dir = join(work, "slow");
  cpSync(join(here, "slow"), dir, { recursive: true });
  const seen = await b.call("plugin.inspect", { path: dir });
  await b.call("settings.update", { values: { "plugins.enabled": true } });
  await b.call("plugin.install", { preview_id: seen.preview_id, permissions: {} });
  const main = await mainPage(app).catch(() => null);
  const shot = async (n) => main && o.out && writeFileSync(join(o.out, `loading-${o.shell}-${n}.png`), Buffer.from((await main.call("Page.captureScreenshot")).data, "base64"));
  const shows = async (sel) => main && (await main.evaluate(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ""`));
  // 从点下去到有加载画面、到页面说第一句话
  if (main) await main.evaluate(`(window.__t = {}, new MutationObserver(() => { const l = document.querySelector(".plugin-loading"); if (l) window.__t.cover ??= performance.now(); if (l?.innerText.includes("插件说")) window.__t.said ??= performance.now(); }).observe(document.body, { childList: true, subtree: true, characterData: true }), window.__t.click = performance.now())`);
  await b.call("plugin.show", { id: "lenny.slow" });
  const up = await b.news(["ready", "ended"], 30);
  if (up.news !== "ready") return wrong(`loading：没有打开（${up.detail}）`);
  /** 页面自己最近报的一次，跳过换地方那一秒。 */
  const says = async (what, good) => {
    let last = null;
    let at = b.events.length;
    for (const end = Date.now() + 12_000; Date.now() < end && !(last && good(last)); await sleep(50)) {
      const ev = b.events.slice(at).find((m) => m.method === "plugin.view" && m.params.busy?.detail);
      if (!ev) continue;
      at = b.events.indexOf(ev) + 1;
      last = JSON.parse(ev.params.busy.detail);
    }
    out[what] = last;
    if (last && good(last)) fine(`loading：${what}，页面觉得看得见，每秒 ${last.fps} 帧，定时器一秒 ${last.ticks} 次，宽 ${last.width}`);
    else wrong(`loading：${what}，页面变慢了：${JSON.stringify(last)}`);
  };
  const quick = (s) => s.visible && s.fps >= 20 && s.ticks >= 15 && s.width > 200;
  await says("加载的时候", quick);
  if (main) {
    const t = await main.evaluate("window.__t");
    out.times = { cover: Math.round(t.cover - t.click), said: Math.round(t.said - t.click) };
    const text = await shows(".plugin-loading");
    await shot("1");
    if (text.includes("慢慢来") && text.includes("插件说：数着帧")) fine(`loading：加载画面在（点下去 ${out.times.cover} 毫秒就有，页面 ${out.times.said} 毫秒说上话）`);
    else wrong(`loading：加载画面不对（${text}）`);
  }
  const view = up.view;
  await b.call("plugin.command", { view, command: "", stop: true });
  await says("按了停下", (s) => quick(s) && s.stopped === 1);
  await b.call("plugin.command", { view, command: "ready" });
  await sleep(1500);
  if (main) {
    await shot("2");
    if (!(await shows(".plugin-loading")) && (await shows(".plugin-busy")).includes("插件说：数着帧")) fine("loading：说好了，加载画面让开，在忙的变成一条");
    else wrong("loading：说好了以后不对");
  }
  await says("看得见的时候", quick);
  if (!main) return out;
  // 按了「停下」，它停了，用户马上又开始一件：不能一上来就写着「正在停…」
  const stopping = await main.evaluate(`(async () => {
    [...document.querySelectorAll(".plugin-busy button")].find((x) => x.innerText.trim() === "停下")?.click();
    await new Promise((r) => setTimeout(r, 200));
    return document.querySelector(".plugin-busy")?.innerText ?? "";
  })()`);
  await b.call("plugin.command", { view, command: "rest" });
  await sleep(700);
  await b.call("plugin.command", { view, command: "ready" });
  await sleep(2200);
  const again = await shows(".plugin-busy");
  if (stopping.includes("正在停…") && again.includes("插件说：数着帧") && again.includes("停下") && !again.includes("正在停…")) fine("loading：停下以后马上又开始一件，又有「停下」可按");
  else wrong(`loading：停下以后又开始一件，进度条不对（${stopping} → ${again}）`);
  // 忙完、又忙起来：插件的页面一个像素都不动（审查 27-07）
  const where = async () => JSON.stringify(await main.evaluate(`(({ left, top, width, height }) => [left, top, width, height])(document.querySelector(".plugin-place").getBoundingClientRect())`));
  const inPage = await pluginPage(app).catch(() => null);
  if (inPage) await inPage.evaluate("(window.__sizes = 0, addEventListener('resize', () => window.__sizes++), 1)");
  const at = [await where()];
  for (const command of ["rest", "ready", "rest", "ready"]) {
    await b.call("plugin.command", { view, command });
    await sleep(2200);
    at.push(await where());
  }
  const sizes = inPage ? await inPage.evaluate("window.__sizes") : 0;
  if (new Set(at).size === 1 && !sizes) fine(`loading：忙完又忙起来，插件的页面没有动过（${at[0]}）`);
  else wrong(`loading：进度条把插件的页面推动了（${at.join(" ")}，页面自己量到变了 ${sizes} 次）`);
  // 忙完以后那一行是空的，看着是面板底部的留白；鼠标和键盘都在别处了才收掉
  const line = () => main.evaluate(`(() => { const l = document.querySelector(".plugin-busy"); return l && { on: l.classList.contains("on"), text: l.innerText.trim(), height: l.offsetHeight }; })()`);
  const height = async () => JSON.parse(await where())[3];
  await main.call("Emulation.setFocusEmulationEnabled", { enabled: true });
  await b.call("plugin.command", { view, command: "rest" });
  await sleep(1500);
  const blank = await line();
  await shot("留白");
  const [lower, before] = [await height(), Date.now()];
  await main.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: 300, y: 400 });
  await sleep(500);
  if (blank && !blank.on && !blank.text && blank.height === 34 && !(await line()) && (await height()) === lower + 34) fine("loading：忙完以后留着一条空白，鼠标离开面板才收掉");
  else wrong(`loading：忙完以后那一行不对（${JSON.stringify(blank)}，鼠标离开以后 ${JSON.stringify(await line())}，高 ${lower} → ${await height()}，${Date.now() - before} 毫秒）`);
  // 聊天那样的页面，输入框贴着底：正在打字时又忙起来，输入框不动；焦点离开输入框，那一行才来
  if (inPage) {
    await inPage.call("Emulation.setFocusEmulationEnabled", { enabled: true });
    await inPage.evaluate(`(() => {
      const t = document.body.appendChild(document.createElement("textarea"));
      t.id = "chat"; t.style.cssText = "position:fixed;left:0;right:0;bottom:0;height:60px";
      t.focus();
      window.__tops = new Set();
      const look = () => { window.__tops.add(t.getBoundingClientRect().top); requestAnimationFrame(look); };
      look();
      return 1;
    })()`);
    await b.call("plugin.command", { view, command: "ready" });
    for (const c of "正在打字的时候它又忙起来了") {
      await inPage.call("Input.insertText", { text: c });
      await sleep(250);
    }
    const typed = await inPage.evaluate(`({ text: document.querySelector("#chat").value, tops: [...window.__tops] })`);
    const during = await line();
    if (typed.text === "正在打字的时候它又忙起来了" && typed.tops.length === 1 && !during) fine(`loading：正在打字时它忙了 3 秒，输入框一直在 ${typed.tops[0]}`);
    else wrong(`loading：打字的时候输入框动了（${JSON.stringify(typed)}，${JSON.stringify(during)}）`);
    await inPage.evaluate(`(document.querySelector("#chat").blur(), 1)`);
    await sleep(1500);
    const after = await line();
    if (after?.on && after.text.includes("插件说")) fine("loading：焦点离开输入框，在忙的那一行才来");
    else wrong(`loading：焦点离开输入框，在忙的那一行没有来（${JSON.stringify(after)}）`);
    await inPage.evaluate(`(document.querySelector("#chat").remove(), 1)`);
    await inPage.call("Emulation.setFocusEmulationEnabled", { enabled: false }); // 开着的话，藏起来了它也说看得见
  } else await b.call("plugin.command", { view, command: "ready" });
  const press = (label) => main.evaluate(`(document.querySelector('.plugin-panel [aria-label^="${label}"]').click(), 1)`);
  await press("显示详情栏");
  await sleep(500);
  await says("收起来、还在忙", quick);
  const spins = await main.evaluate(`!!document.querySelector(".title-btn.working")`);
  if (spins) fine("loading：收起来的时候，标题栏的图标上看得出在忙");
  else wrong("loading：标题栏的图标上看不出在忙");
  await shot("3");
  await b.call("plugin.command", { view, command: "rest" });
  await sleep(4000);
  const page = await pluginPage(app).catch(() => null);
  const state = page && (await page.evaluate("document.visibilityState"));
  if (!page) console.log("· loading：插件的页面没有调试口，歇着的时候藏没藏没有看");
  else if (state === "hidden") fine("loading：收起来、歇着，页面藏起来了，不白花力气");
  else wrong(`loading：收起来、歇着，页面还是 ${state}`);
  return out;
}

/** 插件里指着一条，左边的图上就亮。 */
async function hover(app, work) {
  if (o.shell !== "electron" && !o["plugin-debug-port"]) return console.log("· hover：插件的页面没有调试口，没做");
  const b = app.backend;
  const tree = join(work, "tree");
  for (const [name, size] of [["视频/一.mp4", 9e6], ["视频/二.mp4", 6e6], ["照片/a.jpg", 5e6], ["照片/b.jpg", 4e6], ["缓存/旧/1.tmp", 2e4], ["缓存/2.tmp", 3e6], ["文档/合同.docx", 2e6]]) {
    mkdirSync(join(tree, name, ".."), { recursive: true });
    writeFileSync(join(tree, name), Buffer.alloc(size));
  }
  const main = await mainPage(app);
  await main.evaluate(`(async () => { const i = document.querySelector(".path-input"); i.value = ${JSON.stringify(tree)}; i.dispatchEvent(new Event("input", { bubbles: true })); await new Promise((r) => setTimeout(r, 600)); document.querySelector(".primary.big").click(); })()`);
  await sleep(2500);
  const dir = join(work, "sdk");
  cpSync(join(here, "sdk"), dir, { recursive: true });
  const seen = await b.call("plugin.inspect", { path: dir });
  await b.call("settings.update", { values: { "plugins.enabled": true } });
  await b.call("plugin.install", { preview_id: seen.preview_id, permissions: { "scan.read": true } });
  await b.call("plugin.show", { id: "lenny.probes" });
  await b.news(["ready"], 30);
  await sleep(1500);
  const page = await pluginPage(app);
  const at = (p) => join(tree, p);
  const ask = async (what) => page.evaluate(`sk.view.hover(${JSON.stringify(what)}).catch((e) => String(e))`);
  const move = (x, y) => main.call("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  const leave = () => main.evaluate(`document.documentElement.dispatchEvent(new PointerEvent("pointerleave"))`);
  const shot = async (n) => o.out && writeFileSync(join(o.out, `hover-${n}.png`), Buffer.from((await main.call("Page.captureScreenshot")).data, "base64"));
  const says = () => main.evaluate(`document.querySelector(".mark-from")?.textContent ?? ""`);
  const out = {};
  // （鼠标在主界面里时不亮，而 Linux 上真的指针停在屏幕正中，窗口常常正好开在它下面：先移出去）
  await move(-10, -10);
  await leave();
  for (const [name, what, want] of [
    ["路径", { paths: [at("视频"), at("照片/a.jpg")], color: "#e07a1f" }, (r) => r.shown === 2 && r.nearest === 0],
    ["没画出来的", { paths: [at("缓存/旧/1.tmp")] }, (r) => r.nearest === 1],
    ["类别", { class_id: "image" }, (r) => r.shown === 1 && r.in_view === r.size_on_disk],
    ["一部分", { paths: [tree], filter: "一*" }, (r) => r.shown >= 1],
    ["不在这里", { paths: [join(work, "没有")] }, (r) => r.shown === 0 && r.missing === 1],
    ["过滤式", { filter: "*.mp4" }, (r) => r.shown >= 1],
  ]) {
    const r = (out[name] = await ask(what));
    await sleep(400);
    await shot(name);
    if (want(r) && (await says()).includes("接口测试")) fine(`hover：${name}亮了（${JSON.stringify(r)}，${await says()}）`);
    else wrong(`hover：${name}没有亮对（${JSON.stringify(r)}，${await says()}）`);
  }
  // 正在看哪里：由插件调的工具得出，忙着的时候一直描着，忙完就灭；指着图表时让开
  const marks = () => main.evaluate(`JSON.stringify([[...document.querySelectorAll(".look-mark")].map((e) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round); }), document.querySelector(".look-tag")?.textContent ?? "", document.querySelector(".status-look")?.textContent ?? "", getComputedStyle(document.querySelectorAll(".mark-veil")[1]).opacity])`).then(JSON.parse);
  const look = (path) => page.evaluate(`sk.tools.list && sk.tools.call("list_scans").then((r) => sk.tools.call("list_children", { scan_id: r.scans[0].scan_id, path: ${JSON.stringify(path)} })).then(() => 1, String)`);
  await ask(null);
  await page.evaluate(`(sk.busy.set({ text: "想", show: "icon" }), 1)`);
  await look(at("视频"));
  await sleep(1500);
  out.look = await marks();
  await shot("正在看");
  if (out.look[0].length === 1 && out.look[0][0][2] > 200 && out.look[1].includes("接口测试") && out.look[2].includes("视频") && out.look[3] === "0") fine(`hover：正在看的文件夹描了出来，别处没有压暗（${out.look[1]}；${out.look[2]}）`);
  else wrong(`hover：正在看的没有描对（${JSON.stringify(out.look)}）`);
  await look(join(tree, "缓存", "旧"));
  await sleep(1500);
  const deeper = await marks();
  if (deeper[0].length === 1 && deeper[1].includes("里面") && deeper[2].includes("旧")) fine(`hover：换到下一处，上一处就灭了（${deeper[1]}）`);
  else wrong(`hover：换一处以后不对（${JSON.stringify(deeper)}）`);
  await ask({ class_id: "image" });
  await sleep(500);
  if (!(await marks())[0].length) fine("hover：指着图表时，正在看的让开");
  else wrong("hover：指着图表时，正在看的还描着");
  await ask(null);
  await page.evaluate(`(sk.busy.done(), 1)`);
  await sleep(2000);
  const over = await marks();
  if (!over[0].length && !over[2]) fine("hover：忙完了，描的和状态栏都没了");
  else wrong(`hover：忙完了还在（${JSON.stringify(over)}）`);
  await move(400, 400);
  await sleep(200);
  const inside = await ask({ paths: [at("视频")] });
  if (inside.shown === 0 && !(await says())) fine("hover：鼠标在主界面里时不亮");
  else wrong(`hover：鼠标在主界面里还亮着（${JSON.stringify(inside)}）`);
  await leave();
  const back = await ask({ paths: [at("视频")] });
  await ask(null);
  await sleep(200);
  if (back.shown === 1 && !(await says())) fine("hover：鼠标离开主界面又亮，说不要了就灭");
  else wrong(`hover：离开以后不对（${JSON.stringify(back)}，${await says()}）`);
  // 盘上一直在变：插件只说了一次，画面换了程序自己重算，逐帧看有没有变暗
  const still = await ask({ filter: "*.mp4" });
  await sleep(600);
  const before = await says();
  await main.evaluate(`(() => {
    const all = [...document.querySelectorAll(".mark-canvas, .mark-veil")];
    const w = (window.__steady = { frames: 0, least: 1, silent: 0, gen: new Set() });
    const lit = all.filter((e) => getComputedStyle(e).opacity === "1");
    w.layers = lit.length;
    const step = () => {
      if (w.over) return;
      w.frames++;
      for (const e of lit) w.least = Math.min(w.least, Number(getComputedStyle(e).opacity));
      if (!document.querySelector(".mark-from")?.textContent) w.silent++;
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  })()`);
  const end = Date.now() + 7000;
  let wrote = 0;
  while (Date.now() < end) {
    writeFileSync(at(`视频/新${wrote}.mp4`), Buffer.alloc(4e5));
    if (wrote % 7 === 3) rmSync(at(`视频/新${wrote - 2}.mp4`));
    wrote++;
    await sleep(60);
  }
  const steady = await main.evaluate(`(() => { const w = window.__steady; w.over = true; return JSON.stringify({ frames: w.frames, layers: w.layers, least: w.least, silent: w.silent }); })()`).then(JSON.parse);
  const after = await says();
  out.steady = { ...steady, wrote, before, after };
  await shot("一直在变");
  await ask(null);
  if (still.shown >= 1 && steady.layers > 0 && steady.frames > 60 && steady.least === 1 && steady.silent === 0 && after !== before) fine(`hover：写了 ${wrote} 次文件，${steady.frames} 帧里没有一帧变暗，大小跟着变（${before} → ${after}）`);
  else wrong(`hover：盘上在变的时候不对（${JSON.stringify(out.steady)}）`);
  return out;
}

/** 用户在图上指给插件（设计稿第 5.5 节），用真的鼠标和键盘。 */
async function quote(app, work) {
  if (o.shell !== "electron" && !o["plugin-debug-port"]) return console.log("· quote：插件的页面没有调试口，没做");
  const b = app.backend;
  const tree = join(work, "tree");
  for (const [name, size] of [["视频/一.mp4", 9e6], ["视频/二.mp4", 6e6], ["照片/a.jpg", 5e6], ["照片/b.jpg", 4e6], ["缓存/2.tmp", 3e6], ["文档/合同.docx", 4e6]]) {
    mkdirSync(join(tree, name, ".."), { recursive: true });
    writeFileSync(join(tree, name), Buffer.alloc(size));
  }
  const main = await mainPage(app);
  await main.evaluate(`(async () => { const i = document.querySelector(".path-input"); i.value = ${JSON.stringify(tree)}; i.dispatchEvent(new Event("input", { bubbles: true })); await new Promise((r) => setTimeout(r, 600)); document.querySelector(".primary.big").click(); })()`);
  await sleep(2500);
  const dir = join(work, "sdk");
  cpSync(join(here, "sdk"), dir, { recursive: true });
  const seen = await b.call("plugin.inspect", { path: dir });
  await b.call("settings.update", { values: { "plugins.enabled": true } });
  await b.call("plugin.install", { preview_id: seen.preview_id, permissions: { "scan.read": true } });
  await b.call("plugin.show", { id: "lenny.probes" });
  await b.news(["ready"], 30);
  await sleep(1500);
  const page = await pluginPage(app);
  const got = async () => {
    await sleep(500);
    const all = JSON.parse(await page.evaluate("JSON.stringify(globalThis.quoted.splice(0))"));
    return all.map((q) => ({ from: q.from, total: q.total, names: q.items.map((i) => (i.path ?? i.in ?? "").split(/[\\/]/).pop()).sort(), first: q.items[0] }));
  };
  const box = JSON.parse(await main.evaluate(`JSON.stringify((({ left, top, width, height }) => ({ x: left, y: top, w: width, h: height }))(document.querySelector(".treemap").getBoundingClientRect()))`));
  const CTRL = 2;
  const mouse = (type, x, y, more = {}) => main.call("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, ...more });
  const ctrl = (down) => main.call("Input.dispatchKeyEvent", { type: down ? "keyDown" : "keyUp", key: "Control", code: "ControlLeft", windowsVirtualKeyCode: 17, modifiers: down ? CTRL : 0 });
  const shot = async (n) => o.out && writeFileSync(join(o.out, `quote-${n}.png`), Buffer.from((await main.call("Page.captureScreenshot")).data, "base64"));
  const drag = async (from, to, modifiers, n) => {
    await mouse("mouseMoved", from.x, from.y, { modifiers, buttons: 0 });
    await mouse("mousePressed", from.x, from.y, { modifiers });
    for (const k of [0.2, 0.6, 1]) await mouse("mouseMoved", from.x + (to.x - from.x) * k, from.y + (to.y - from.y) * k, { modifiers });
    await sleep(300);
    if (n) await shot(n);
    await mouse("mouseReleased", to.x, to.y, { modifiers });
  };
  const middle = { x: box.x + box.w / 2, y: box.y + box.h / 2 };
  const out = {};
  const say = (what, ok, r) => (ok ? fine(`quote：${what}（${JSON.stringify(r)}）`) : wrong(`quote：${what}不对（${JSON.stringify(r)}）`));
  const next = async () => {
    // （V 轮换三种图；键要落在主界面里）
    await mouse("mouseMoved", middle.x, middle.y, { buttons: 0 });
    for (const type of ["keyDown", "keyUp"]) await main.call("Input.dispatchKeyEvent", { type, key: "v", code: "KeyV", windowsVirtualKeyCode: 86, ...(type === "keyDown" && { text: "v" }) });
    await sleep(1500);
  };
  for (const visual of ["treemap", "flame", "flame-polar"]) {
    if (visual !== "treemap") await next();
    // 整幅图框起来：最外面的文件夹各算一个
    await ctrl(true);
    await drag({ x: box.x + 1, y: box.y + 1 }, { x: box.x + box.w - 2, y: box.y + box.h - 2 }, CTRL, visual);
    await ctrl(false);
    const all = (out[visual] = await got());
    say(`${visual} 上框住整幅图`, all.length === 1 && all[0].from === "items" && all[0].total >= 4 && ["照片", "视频"].every((n) => all[0].names.includes(n)), all.map((q) => [q.total, q.names]));
  }
  await next();
  // 按住 Ctrl 单击两下再点回一个；松开才交
  await ctrl(true);
  const spots = [{ x: box.x + box.w * 0.1, y: box.y + box.h * 0.5 }, { x: box.x + box.w * 0.9, y: box.y + box.h * 0.85 }];
  for (const p of [spots[0], spots[1], spots[0]]) (await mouse("mousePressed", p.x, p.y, { modifiers: CTRL }), await mouse("mouseReleased", p.x, p.y, { modifiers: CTRL }));
  const early = await got();
  await ctrl(false);
  const one = await got();
  say("Ctrl 单击：松开才交，点回去的不算", !early.length && one.length === 1 && one[0].total === 1, one);
  // Esc 不交
  await ctrl(true);
  await mouse("mousePressed", spots[0].x, spots[0].y, { modifiers: CTRL });
  await mouse("mouseReleased", spots[0].x, spots[0].y, { modifiers: CTRL });
  await main.call("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, modifiers: CTRL });
  await ctrl(false);
  say("Esc 不交", !(await got()).length, "");
  // 右键
  await mouse("mousePressed", spots[0].x, spots[0].y, { button: "right", buttons: 2 });
  await mouse("mouseReleased", spots[0].x, spots[0].y, { button: "right" });
  await sleep(500);
  await shot("右键");
  await main.evaluate(`[...document.querySelectorAll(".ctxmenu .cm-item")].find((e) => e.textContent.includes("引用到「接口测试」"))?.click()`);
  const menu = await got();
  say("右键引用", menu.length === 1 && menu[0].total === 1 && !!menu[0].first.path && menu[0].first.size_on_disk > 0, menu);
  // 拖到插件的页面上
  const to = JSON.parse(await main.evaluate(`JSON.stringify((({ left, top, width, height }) => ({ x: left + width / 2, y: top + height / 2 }))(document.querySelector(".plugin-place").getBoundingClientRect()))`));
  await drag(middle, to, 0, "拖");
  const dropped = await got();
  say("拖过去", dropped.length === 1 && dropped[0].total === 1, dropped);
  await drag(middle, spots[1], 0);
  say("拖到别处不算", !(await got()).length, "");
  // 命令面板：选中的、整个画面
  const press = async (key, code, vk, modifiers = 0, text) => {
    for (const type of ["keyDown", "keyUp"]) await main.call("Input.dispatchKeyEvent", { type, key, code, windowsVirtualKeyCode: vk, modifiers, ...(type === "keyDown" && text && { text }) });
  };
  const click = async (p, more = {}) => (await mouse("mousePressed", p.x, p.y, more), await mouse("mouseReleased", p.x, p.y, more));
  const palette = async (words) => {
    await press("k", "KeyK", 75, CTRL);
    await sleep(500);
    await main.call("Input.insertText", { text: words });
    await sleep(900);
    await shot(`面板-${words}`);
    await press("Enter", "Enter", 13, 0, "\r");
    return got();
  };
  await click(spots[0]);
  await sleep(500);
  const picked = await palette("把选中的引用到");
  say("命令面板：选中的", picked.length === 1 && picked[0].from === "items" && picked[0].names[0] === "一.mp4", picked);
  const whole = await palette("把整个画面引用到");
  say("命令面板：整个画面", whole.length === 1 && whole[0].from === "view" && whole[0].names[0] === "tree", whole);
  // 匹配结果里的一行
  const filter = async (text) => {
    await main.evaluate(`(() => { const i = document.querySelector(".filter-input, .toolbar input"); i.focus(); i.select(); })()`);
    await main.call("Input.insertText", { text });
    await press("Enter", "Enter", 13, 0, "\r");
    await sleep(1500);
  };
  const centre = async (sel, words = "") => JSON.parse(await main.evaluate(`JSON.stringify((() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => x.textContent.includes(${JSON.stringify(words)})); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })())`));
  const choose = async () => {
    await sleep(500);
    await main.evaluate(`[...document.querySelectorAll(".ctxmenu .cm-item")].find((e) => e.textContent.includes("引用到「接口测试」"))?.click()`);
    return got();
  };
  const right = async (p) => (await mouse("mousePressed", p.x, p.y, { button: "right", buttons: 2 }), await mouse("mouseReleased", p.x, p.y, { button: "right" }));
  // （和插件的面板轮流用右栏：收起插件，指一行，它回来）
  const away = async () => (await main.evaluate(`document.querySelector('.plugin-panel [aria-label^="显示详情栏"]').click()`), await sleep(800));
  const back = () => main.evaluate(`!!document.querySelector(".plugin-panel")?.getBoundingClientRect().width`);
  await away();
  await filter("*.jpg");
  await shot("结果");
  await right(await centre(".res-row", "jpg"));
  const row = await choose();
  say("匹配结果里的一行，收着的插件回来了", (await back()) && row.length === 1 && row[0].names[0].endsWith(".jpg") && row[0].first.size_on_disk > 0, row);
  // 类别统计里的一类
  await filter("");
  await away();
  await sleep(800);
  await main.evaluate(`[...document.querySelectorAll(".inspector button")].find((e) => e.textContent.trim() === "类别")?.click()`);
  await sleep(800);
  await shot("类别");
  const cls = await centre(".cstat-row");
  if (cls) {
    await right(cls);
    const of = await choose();
    say("类别统计里的一类，收着的插件回来了", (await back()) && of.length === 1 && of[0].from === "class" && of[0].first?.files > 0, of);
  } else wrong("quote：没有找到类别统计的行");
  // 没有能收引用的：按着 Ctrl 点一下、点两下，和没有插件时一样
  await b.call("plugin.permission", { id: "lenny.probes", permission: "scan.read", allowed: false });
  await sleep(800);
  const crumbs = () => main.evaluate(`document.querySelector(".crumbs, .breadcrumb, .address, .toolbar")?.textContent ?? ""`);
  const top = await crumbs();
  await ctrl(true);
  await click(spots[0], { modifiers: CTRL });
  await sleep(300);
  const drawn = await main.evaluate(`!!document.querySelector(".quote-picked, .quote-count, .quote-menu")`);
  await sleep(700);
  const over = JSON.parse(await main.evaluate(`JSON.stringify((({ left, top, width }) => ({ x: left + width * 0.2, y: top + 8 }))(document.querySelector(".treemap").getBoundingClientRect()))`));
  await click(over, { modifiers: CTRL });
  await click(over, { modifiers: CTRL, clickCount: 2 });
  await ctrl(false);
  await sleep(1500);
  await shot("没有插件");
  const inside = await crumbs();
  say("没有能收引用的插件：Ctrl 点什么都不多出来，双击照样放大", !drawn && inside !== top && inside.includes("视频"), { drawn, inside: inside.slice(0, 60) });
  return out;
}

/** 界面 5 秒没人动就先做自检，它自己要一两秒。 */
const QUIET = 10_000;

/** 第一个插件：等过空闲再开，不用再等自检。（Linux 的 Tauri 不先试：见 trying。） */
async function warm(app, work) {
  if (process.platform === "linux" && o.shell === "tauri") return console.log("· warm：Linux 的 Tauri 不自己先试（安全审查 33-04），没做");
  const b = app.backend;
  const dir = join(work, "slow");
  cpSync(join(here, "slow"), dir, { recursive: true });
  const seen = await b.call("plugin.inspect", { path: dir });
  await b.call("settings.update", { values: { "plugins.enabled": true } });
  await b.call("plugin.install", { preview_id: seen.preview_id, permissions: {} });
  await sleep(QUIET);
  const at = Date.now();
  await b.call("plugin.show", { id: "lenny.slow" });
  const up = await b.news(["ready", "ended"], 30);
  const took = Date.now() - at;
  // （自检里光是等晚到的就要 0.2 秒，页面自己还要试一秒多）
  if (up?.news === "ready" && took < 1200) fine(`warm：空闲时已经试过，第一次打开 ${took} 毫秒`);
  else wrong(`warm：第一次打开还是要等（${took} 毫秒，${JSON.stringify(up)}）`);
  return { took };
}

/** 主界面这时多大（像素）、有没有键盘、收到过几下按键。没有调试口的由程序的 `probe` 特性说。 */
async function mainState(app) {
  const said = async () => {
    if (app.debug) {
      app.main ??= await mainPage(app);
      return app.main.evaluate(`((k) => [Math.round(innerWidth * devicePixelRatio), Math.round(innerHeight * devicePixelRatio), +document.hasFocus(), k.n].join(" "))(window.__skKeys ??= (() => { const k = { n: 0 }; addEventListener("keydown", () => k.n++, true); return k; })())`);
    }
    // （最后一行可能还没有写完）
    return readFileSync(join(app.work, "pings.txt"), "utf8").split("\n").at(-2)?.split(" ").slice(1).join(" ") ?? "";
  };
  const [width, height, focus, keys] = (await said()).split(" ").map(Number);
  return { width, height, focus: !!focus, keys };
}

/** 在插件的输入框里打着字，切出去再回来，接着打：字都在原来的地方，主界面一个快捷键也没有触发（审查 41-01）。
 *  主界面的图上选着一个文件夹：键要是到了那里，V 换图，Delete 把它放进删除篮。 */
async function comeBack({ app, b, win, main, page, view, tree }) {
  const out = {};
  for (const [name, size] of [["视频/一.mp4", 9e6], ["照片/a.jpg", 5e6], ["缓存/2.tmp", 3e6]]) {
    mkdirSync(join(tree, name, ".."), { recursive: true });
    writeFileSync(join(tree, name), Buffer.alloc(size));
  }
  await win("size", 1400, 850); // 开始页和图要放得下
  await main.evaluate(`(async () => { const i = document.querySelector(".path-input"); i.value = ${JSON.stringify(tree)}; i.dispatchEvent(new Event("input", { bubbles: true })); await new Promise((r) => setTimeout(r, 600)); document.querySelector(".primary.big").click(); })()`);
  await sleep(2500);
  await page.evaluate(`(() => { const t = document.createElement("textarea"); t.id = "chat"; t.style.cssText = "position:fixed;left:0;right:0;bottom:0;height:60px"; document.body.append(t); return 1; })()`);
  await main.evaluate(`(window.__m ??= (() => { const l = []; addEventListener("keydown", (e) => l.push(e.key), true); return l; })(), 1)`);
  const spot = await main.evaluate(`(() => { const r = document.querySelector(".treemap").getBoundingClientRect(); return [r.left + r.width * 0.62, r.top + r.height / 2].map(Math.round); })()`);
  const state = async () => ({
    typed: await page.evaluate(`document.querySelector("#chat")?.value ?? ""`),
    heard: await main.evaluate("window.__m.splice(0).join(' ')"),
    basket: (await b.call("basket.list")).items.length,
    visual: await main.evaluate(`[...document.querySelectorAll(".toolbar [aria-checked=true], .toolbar [aria-pressed=true], .toolbar .active")].map((x) => x.getAttribute("aria-label") || x.title || x.innerText).join(" ")`),
  });
  /** 键盘交给插件的输入框，光标在两个字中间。 */
  const into = async () => {
    await b.call("plugin.command", { view, command: "ready" });
    for (const type of ["mousePressed", "mouseReleased"]) await main.call("Input.dispatchMouseEvent", { type, x: spot[0], y: spot[1], button: "left", clickCount: 1 }); // 选着一块
    await sleep(400);
    await main.evaluate(`(window.sk.plugins.focus(false), document.activeElement?.blur(), 1)`);
    await sleep(300);
    await main.evaluate(`(document.querySelector(".plugin-place").focus(), 1)`);
    await sleep(500);
    await page.evaluate(`(() => { const t = document.querySelector("#chat"); t.value = "ad"; t.focus(); t.setSelectionRange(1, 1); return 1; })()`);
    await win("key", "b");
    await sleep(400);
    return state();
  };
  const outOf = async (how) => (await win(how), await sleep(700));
  const check = async (what, bad) => {
    out[what] = bad ?? "好";
    if (bad) wrong(`frame：${what}：${bad}`);
    else fine(`frame：${what}`);
  };
  const told = (s) => `插件的输入框里是「${s.typed}」，主界面收到「${s.heard}」，删除篮里 ${s.basket} 项，图 ${s.visual}`;

  for (const [how, leave, back] of [["切走再切回来", "away", "back"], ["最小化再回来", "min", "restore"]]) {
    const was = await into();
    if (was.typed !== "abd") await check(`${how}以前，键盘在插件的输入框里`, told(was));
    await outOf(leave);
    await win(back);
    // 一回来就打。Electron 最小化回来的头几毫秒两边都没有键盘，按的键没有人收（也不会到主界面），人打不了那么快
    if (o.shell === "electron" && back === "restore") await sleep(150);
    await win("key", "c", "v", "v", "Delete");
    await sleep(900);
    const now = await state();
    // （c v v 在 b 和 d 中间，Delete 删掉 d）
    await check(`在插件里打着字，${how}马上接着打，字都在原来的地方，主界面什么都没有收到`, now.typed === "abcvv" && !now.heard && now.basket === was.basket && now.visual === was.visual ? undefined : `${told(now)}（以前：${told(was)}）`);
  }

  // 焦点在密码框里时插件的视图藏着，键盘不留在它那里；从密码框按 Tab 进插件，视图露面比键盘晚到一步
  await main.evaluate(`(() => { window.__m.splice(0); const i = document.createElement("input"); i.type = "password"; i.id = "pass"; i.style = "position:fixed;left:10px;top:200px;z-index:9"; document.body.append(i); i.focus(); return 1; })()`);
  await sleep(700);
  await win("key", "p");
  await sleep(400);
  {
    const [typed, s] = [await main.evaluate(`document.querySelector("#pass").value`), await state()];
    await check("键盘在插件里时焦点到了密码框，打的字进密码框，不进插件", typed === "p" && !s.typed.includes("p") ? undefined : `密码框里是「${typed}」，${told(s)}`);
  }
  await main.evaluate(`(document.activeElement.blur(), document.querySelector(".plugin-place").focus(), 1)`);
  await sleep(700);
  await page.evaluate(`(() => { const t = document.querySelector("#chat"); t.value = ""; t.focus(); return 1; })()`);
  await win("key", "b");
  await sleep(400);
  {
    const s = await state();
    await check("从密码框按 Tab 进插件，字打得进去", s.typed === "b" && !s.heard ? undefined : told(s));
    await main.evaluate(`(document.querySelector("#pass").remove(), 1)`);
  }

  const show = async () => (await b.call("plugin.show", { id: "lenny.slow" }), await sleep(900));
  await covered({ win, main, page, check, into, show });

  // 出去的时候，程序弹出了询问框（PluginQuestion 就是这样收回键盘的）
  let was = await into();
  await outOf("away");
  await main.evaluate(`(window.sk.plugins.focus(false), 1)`);
  await sleep(200);
  await win("back");
  await sleep(500);
  await win("key", "F9");
  await sleep(500);
  let now = await state();
  await check("出去的时候程序要收回键盘，回来以后键盘在主界面", now.heard === "F9" && now.typed === was.typed ? undefined : told(now));

  // 用鼠标点着图回来
  if (process.platform !== "win32" || o.shell === "tauri") {
    was = await into();
    await outOf("away");
    if (process.platform === "win32") await win("clicked"), await win("back");
    else await win("clicked", ...spot);
    await sleep(700);
    await win("key", "F9");
    await sleep(500);
    now = await state();
    await check("用鼠标点着图回来，键盘在主界面", now.heard === "F9" && now.typed === was.typed ? undefined : told(now));
  }

  // 出去的时候，插件的面板收起来了，它还在忙（页面还在窗口角上露着一点）
  was = await into();
  await outOf("away");
  await main.evaluate(`(document.querySelector('.plugin-panel [aria-label^="显示详情栏"]').click(), 1)`);
  await sleep(500);
  await win("back");
  await win("key", "v", "Delete"); // 这几下是接着打给插件的
  await sleep(300);
  now = await state();
  await check("出去的时候插件收起来了，一回来打的字不当快捷键", now.typed === was.typed && now.basket === was.basket && now.visual === was.visual ? undefined : `${told(now)}（以前：${told(was)}）`);
  await sleep(900);
  await win("key", "F9");
  await sleep(500);
  now = await state();
  await check("停一下以后，键盘在主界面", now.heard.endsWith("F9") ? undefined : told(now));
  // 对照：同样的键，键盘真在主界面时就是快捷键
  was = now;
  await win("key", "Delete");
  await sleep(700);
  await win("key", "v");
  await sleep(700);
  now = await state();
  await check("对照：键盘在主界面时，V 换图，Delete 放进删除篮", now.basket > was.basket && now.visual !== was.visual ? undefined : `${told(now)}（以前：${told(was)}）`);
  await b.call("basket.clear");
  await b.call("plugin.show", { id: "lenny.slow" });
  await sleep(800);
  await main.evaluate(`(document.activeElement?.blur(), 1)`);
  await page.evaluate(`(document.querySelector("#chat").remove(), 1)`);
  return out;
}

/** 插件的视图藏着又露出来（浮层盖上又走，密码框用完）：键盘在谁手里就还在谁手里，不会自己跳过去。主界面已经有键盘时
 *  不会再「得到」一次，记录跟不上的话，视图一露面就把正在主界面里打的字抢走（审查 11d2a5c9）。 */
async function covered({ win, main, page, check, into, show }) {
  const keys = async (...k) => (await win("key", ...k), await sleep(400));
  const field = (id) => main.evaluate(`document.querySelector("${id}")?.value ?? "没有"`);
  const chat = () => page.evaluate(`document.querySelector("#chat").value`);
  const heard = () => main.evaluate("window.__m.splice(0).join(' ')");
  const make = (type, id, left) => main.evaluate(`(() => { const i = document.createElement("input"); i.type = "${type}"; i.id = "${id}"; i.style = "position:fixed;left:${left}px;top:200px;width:120px;height:30px;z-index:9"; document.body.append(i); return 1; })()`);
  /** 程序自己冒出来的一条，盖在插件上面；它走了 */
  const over = async () => (await main.evaluate(`(() => { const r = document.querySelector(".plugin-place").getBoundingClientRect(); const d = document.createElement("div"); d.className = "toast"; d.id = "over"; d.style = "position:fixed;left:" + (r.left + 20) + "px;top:" + (r.top + 20) + "px;width:100px;height:40px;right:auto;bottom:auto"; d.textContent = "x"; document.body.append(d); return 1; })()`), await sleep(900));
  const off = async () => (await main.evaluate(`(document.querySelector("#over").remove(), 1)`), await sleep(1200));
  const spotOf = (id) => main.evaluate(`(() => { const r = document.querySelector("${id}").getBoundingClientRect(); return [r.left + 10, r.top + 10].map((x) => Math.round(x * devicePixelRatio)); })()`);
  const click = async (id) => {
    await win("click", ...(await spotOf(id)));
  };
  await make("password", "pass", 10);
  await make("text", "yy", 160);

  for (const how of ["脚本把焦点放回输入框", "用户点了输入框"]) {
    await into();
    await main.evaluate(`(window.sk.plugins.focus(false), 1)`);
    await sleep(300);
    await main.evaluate(`(document.querySelector("#yy").value = "", document.querySelector("#pass").focus(), 1)`);
    await sleep(700);
    // 按 Tab 走到插件那里，视图还没露面；马上又回到主界面的输入框
    await main.evaluate(`(document.activeElement.blur(), document.querySelector(".plugin-place").focus(), ${how.startsWith("脚本") ? `document.querySelector("#yy").focus(), ` : ""}1)`);
    if (how.startsWith("用户")) await click("#yy");
    await sleep(900);
    await keys("m", "n");
    const [y, c] = [await field("#yy"), await chat()];
    await check(`插件的视图还没露面，${how}，接着打的字在输入框里`, y === "mn" && !/[mn]/.test(c) ? undefined : `输入框里是「${y}」，插件里是「${c}」`);
  }

  await into();
  await heard();
  await over();
  await keys("e");
  const [during, there] = [await heard(), await chat()];
  await off();
  await keys("f");
  const [after, then] = [await heard(), await chat()];
  await check("插件拿着键盘时被浮层盖住，盖着时打的字不当快捷键", !during ? undefined : `主界面收到「${during}」`);
  await check("浮层走了，键盘还在插件里", !after && then.includes("f") ? undefined : `主界面收到「${after}」，插件里是「${then}」（盖着时「${there}」）`);

  // 盖着的时候用户点了插件那一块，又回到主界面的输入框（审查 46-01）
  for (const [wait, how] of [[500, "半秒后"], [60, "马上"]]) {
    await into();
    await main.evaluate(`(window.sk.plugins.focus(false), document.querySelector("#yy").value = "", 1)`);
    await over();
    await main.evaluate(`(document.querySelector(".plugin-place").focus(), 1)`);
    await sleep(wait);
    await win("click", ...(await spotOf("#yy")));
    await sleep(wait);
    await keys("i");
    await off();
    await keys("j");
    const [y, c] = [await field("#yy"), await chat()];
    await check(`盖着的时候点了插件，${how}又回输入框打字，浮层走了接着打，字都在那里`, y === "ij" && !/[ij]/.test(c) ? undefined : `输入框里是「${y}」，插件里是「${c}」`);
  }

  // 说了要给插件，它却收起来了，还在窗口外面接着忙：没有人看得见的页面拿不到键盘
  await into();
  await main.evaluate(`(window.sk.plugins.focus(false), document.activeElement?.blur(), 1)`);
  await over();
  await heard();
  await main.evaluate(`(document.querySelector(".plugin-place").focus(), document.querySelector('.plugin-panel [aria-label^="显示详情栏"]').click(), 1)`);
  await sleep(900);
  await keys("F9");
  {
    const [m, there] = [await heard(), await page.evaluate("document.hasFocus()")];
    await check("说了要给插件、它马上又收起来了，键盘还在主界面", m === "F9" && !there ? undefined : `主界面收到「${m}」，键盘${there ? "" : "不"}在插件里`);
  }
  await off();
  await show();
  for (const small of [false, true]) {
    await into();
    await main.evaluate(`(document.querySelector("#yy").value = "", 1)`);
    await over();
    await click("#yy");
    await sleep(400);
    await keys("g");
    if (small) await win("min"), await sleep(500), await win("restore"), await sleep(700);
    await off();
    await keys("h");
    const [y, c] = [await field("#yy"), await chat()];
    await check(`盖着的时候到主界面的输入框里打字${small ? "，中间最小化过一次" : ""}，浮层走了接着打，字都在那里`, y === "gh" && !/[gh]/.test(c) ? undefined : `输入框里是「${y}」，插件里是「${c}」`);
  }
  await main.evaluate(`(document.querySelector("#pass").remove(), document.querySelector("#yy").remove(), window.__m.splice(0), 1)`);
}

/** 有视图开完就关以后，窗口还管得住主界面。wry 0.57 关掉任何一个视图，都把主窗口上给主界面用的钩子一起拆掉。 */
async function frame(app, work) {
  if (!(await mainWindow(app.child.pid, "look"))) return console.log("· frame：这里没有办法改窗口，没做");
  const b = app.backend;
  const win = (...a) => mainWindow(app.child.pid, ...a);
  const out = {};
  const dir = join(work, "slow");
  cpSync(join(here, "slow"), dir, { recursive: true });
  const seen = await b.call("plugin.inspect", { path: dir });
  await b.call("settings.update", { values: { "plugins.enabled": true } });
  await b.call("plugin.install", { preview_id: seen.preview_id, permissions: {} });

  /** 每一步：改窗口，等主界面跟上。窗口里面和主界面的差（边框）一直是同一个数。 */
  const sizes = async (when) => {
    const bad = [];
    for (const [what, ...step] of [["1300×800", "size", 1300, 800], ["1000×700", "size", 1000, 700], ["1400×850", "size", 1400, 850], ["最大化", "max"], ["还原", "restore"], ["最小化再回来", "min", "restore"], ["又改成 1200×750", "size", 1200, 750]]) {
      if (step[0] === "min") await win("min"), await sleep(800), step.shift();
      await win(...step);
      let [w, m] = [];
      for (const end = Date.now() + 3000; Date.now() < end; ) {
        await sleep(300);
        [w, m] = [await win("look"), await mainState(app)];
        if (Math.abs(w.width - m.width) <= 2 && Math.abs(w.height - m.height) <= 2) break;
      }
      if (Math.abs(w.width - m.width) > 2 || Math.abs(w.height - m.height) > 2) bad.push(`${what}：窗口里面 ${w.width}×${w.height}，主界面 ${m.width}×${m.height}`);
    }
    out[when] = bad;
    if (bad.length) wrong(`frame：${when}，主界面没有跟着窗口（${bad.join("；")}）`);
    else fine(`frame：${when}，改大小、最大化、还原、最小化再回来，主界面都跟着`);
  };
  /** 切到别的窗口再切回来，和最小化再回来，各按一下键，看谁收到。 */
  const keys = async (when, want) => {
    const heard = async () => [(await mainState(app)).keys, want === "插件" ? await theirs() : 0];
    const press = async () => {
      const was = await heard();
      const at = await win("key", "F9");
      await sleep(600);
      const now = await heard();
      return { who: now[0] > was[0] ? "主界面" : now[1] > was[1] ? "插件" : "没有人", focus: at.focus };
    };
    const before = await press();
    out[`键盘 ${when}`] = { before };
    for (const [how, go, back] of [["切走再切回来", "away", "back"], ["最小化再回来", "min", "restore"]]) {
      await win(go);
      await sleep(700);
      await win(back);
      await sleep(900);
      const after = await press();
      out[`键盘 ${when}`][how] = after;
      if (after.who === want) fine(`frame：${when}，${how}，键盘在${want}那里`);
      else wrong(`frame：${when}，${how}，按键到了${after.who}（该是${want}；以前是${before.who}；${JSON.stringify(after)}）`);
    }
  };

  /** 插件说它收到过几下：它忙着的时候每秒说一次。 */
  const theirs = async () => {
    const from = b.events.length;
    for (const end = Date.now() + 5000; Date.now() < end; await sleep(50)) {
      const said = b.events.slice(from).filter((m) => m.method === "plugin.view" && m.params.busy?.detail);
      if (said.length > 1) return JSON.parse(said.at(-1).params.busy.detail).keys; // （第一条可能是之前量的）
    }
    throw new Error("插件没有说话");
  };

  const tried = process.platform !== "linux" || o.shell !== "tauri"; // （那里不自己先试）
  await sleep(tried ? QUIET : 500);
  await sizes(tried ? "空闲时先试过隔离" : "刚打开");
  await keys(tried ? "空闲时先试过隔离" : "刚打开", "主界面");
  let inside = false;
  for (const round of ["第一次", "第二次"]) {
    b.events.length = 0;
    await b.call("plugin.show", { id: "lenny.slow" });
    const up = await b.news(["ready", "ended"], 30);
    if (up?.news !== "ready") return wrong(`frame：没有打开（${JSON.stringify(up)}）`);
    await b.call("plugin.command", { view: up.view, command: "ready" });
    await sleep(1500);
    if (round === "第一次") {
      await sizes("插件开着");
      const main = await mainPage(app).catch(() => null);
      const page = main && (await pluginPage(app).catch(() => null));
      if (page) out.typing = await comeBack({ app, b, win, main, page, view: up.view, tree: join(work, "tree") });
      else console.log("· frame：两边的页面没有都开着调试口，没有看插件的输入框里打进去的字");
      // 用户按 Tab 走进插件；没有调试口的，用真的鼠标点进去
      if (main) await main.evaluate(`(document.querySelector(".plugin-place").focus(), 1)`);
      else if (process.platform === "linux") await (await clicker(app)).click();
      if (main || process.platform === "linux") {
        await sleep(600);
        await keys("键盘在插件里", "插件");
        inside = true;
      }
    }
    await b.call("plugin.enable", { id: "lenny.slow", enabled: false });
    await b.news(["ended"], 10);
    await sleep(1000);
    if (round === "第一次" && inside) {
      // 不用切走，键盘马上就回到主界面
      const was = (await mainState(app)).keys;
      const at = await win("key", "F9");
      await sleep(600);
      if ((await mainState(app)).keys > was) fine("frame：键盘在插件里的时候它关掉了，键盘回到主界面");
      else wrong(`frame：键盘在插件里的时候它关掉了，按键没有人收（${JSON.stringify(at)}）`);
      await keys("键盘在插件里的时候它关掉了", "主界面");
    }
    await sizes(`插件${round}开过又关掉`);
    await keys(`插件${round}开过又关掉`, "主界面");
    await b.call("plugin.enable", { id: "lenny.slow", enabled: true });
  }
  return out;
}

/** 系统先挑到浏览器不肯连的端口：能走到这里，界面就已经连上了后端（start 等过它的会话）。 */
async function ports(app, work) {
  const port = Number(new URL(app.backend.url).port);
  if (REFUSED.includes(port)) wrong(`ports：后端还在 ${port} 上，浏览器不肯连`);
  else fine(`ports：后端没有用 6666、6000、10080，换到了 ${port}，界面连上了`);
  const dir = join(work, "slow");
  cpSync(join(here, "slow"), dir, { recursive: true });
  const seen = await app.backend.call("plugin.inspect", { path: dir });
  await app.backend.call("settings.update", { values: { "plugins.enabled": true } });
  await app.backend.call("plugin.install", { preview_id: seen.preview_id, permissions: {} });
  await app.backend.call("plugin.show", { id: "lenny.slow" });
  const up = await app.backend.news(["ready", "ended"], 30);
  if (up?.news === "ready") fine("ports：自检过了，插件打得开");
  else wrong(`ports：插件没有打开（${JSON.stringify(up)}）`);
  return { port };
}

/** 防线拆掉以后，插件一句话都不该说得出来。 */
async function walls(app, dir, wait = 0, how = "") {
  const b = app.backend;
  const seen = await b.call("plugin.inspect", { path: dir });
  await b.call("settings.update", { values: { "plugins.enabled": true } });
  await b.call("plugin.install", { preview_id: seen.preview_id });
  await sleep(wait);
  await b.call("plugin.show", { id: "lenny.probes" });
  const up = await b.news(["ready", "ended"], 20);
  const { lines } = await b.call("plugin.log", { id: "lenny.probes" });
  if (up?.news === "ended" && up.detail === "exposed" && !lines.length) fine(`walls：防线拆掉以后，${wait ? "空闲时先试过，再打开" : ""}自检拦下来了，插件没有打开${how}`);
  else wrong(`walls：防线拆掉了${how}，插件照样打开：${JSON.stringify(up)}，说了 ${lines.length} 句话`);
  return up;
}

/** 已知漏的：和 docs/plugins.md 第 1 节写的一致，多一个都算失败。 */
const KNOWN = {
  "tauri-darwin": { "net.preconnect": "macOS 的预连接能碰到本机的端口，不带数据（第 1 节）" },
};

/** 捣乱的插件要在这么多秒里被停掉，其间主界面照常。 */
async function stopped(app, test, how, seconds) {
  await until(app, new Map(), "up", 20);
  const before = await renderers(app);
  const p = await pinger(app);
  const end = await app.backend.news(["ended"], seconds);
  const s = quick(test, await p.stop());
  if (end?.detail === how || (how === "memory" && end?.detail === "crashed")) fine(`${test}：被停掉了（${end.detail}）`);
  else wrong(`${test}：没有被停掉（${JSON.stringify(end)}）`);
  await gone(app, test, before);
  return s;
}

async function ended(app, test, how) {
  const end = await app.backend.news(["ended"], 10);
  if (end && (!how || end.detail === how)) fine(`${test}：视图结束了（${end.detail}）`);
  else wrong(`${test}：视图没有结束（${JSON.stringify(end)}）`);
}

/** 网页进程（Chromium 的 renderer、WebKitGTK 的 WebKitWebProcess）；macOS 的由系统起，认不出是谁的，按名字数。 */
async function renderers(app) {
  return tree(await processes(), app.child.pid).filter((p) => /renderer/.test(p.type) || /WebKitWebPro|WebKit\.WebContent/.test(p.name));
}

/** Linux：系统的沙箱在不在，看真的网页进程（自己的进程空间、看不看得到家目录），程序说的要和它一样。
 *  SKP_SANDBOX=1：这里应该有；0：这里没有，插件照样打得开，主窗口不受影响。 */
async function sandbox(app, dir) {
  const had = new Set((await renderers(app)).map((p) => p.pid));
  await openPlugin(app, dir);
  const page = (await renderers(app)).filter((p) => !had.has(p.pid));
  const field = (pid, name) => new RegExp(`^${name}:\\s*(.*)$`, "m").exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1].trim();
  // 家目录里放一个文件：沙箱里可能有同名的空文件夹
  const mark = join(homedir(), `sk-iso-${process.pid}`);
  writeFileSync(mark, "x");
  const seen = page.map((p) => {
    const home = existsSync(`/proc/${p.pid}/root/`) ? existsSync(`/proc/${p.pid}/root${mark}`) : null; // null：看不了
    return { name: p.name, own: field(p.pid, "NSpid").split(/\s+/).length > 1, filter: field(p.pid, "Seccomp"), home };
  });
  rmSync(mark);
  await sleep(6000); // 程序过一会儿也看一眼真的进程
  const { no_sandbox } = await app.backend.call("plugin.list");
  const kept = seen.length > 0 && seen.every((p) => p.own && p.filter === "2" && p.home !== true);
  const said = `网页进程 ${JSON.stringify(seen)}，程序说${no_sandbox ? "没有" : "有"}`;
  if (kept === !no_sandbox) fine(`sandbox：${said}`);
  else wrong(`sandbox：和真的不一样：${said}`);
  const want = process.env.SKP_SANDBOX;
  if (want && kept !== (want === "1")) wrong(`sandbox：这里应该${want === "1" ? "有" : "没有"}`);
  // 关掉再开几次：沙箱带来的进程（bwrap、xdg-dbus-proxy）不能越积越多
  const helpers = async () => tree(await processes(), app.child.pid).filter((p) => /bwrap|xdg-dbus/.test(p.name)).length;
  const once = await helpers();
  for (let i = 0; i < 4; i++) {
    app.backend.events.length = 0;
    await app.backend.call("plugin.enable", { id: "lenny.probes", enabled: false });
    await app.backend.news(["ended"], 10);
    await app.backend.call("plugin.enable", { id: "lenny.probes", enabled: true });
    await app.backend.call("plugin.show", { id: "lenny.probes" });
    await app.backend.news(["ready"], 20);
  }
  await sleep(1500);
  const more = await helpers();
  if (more <= once) fine(`sandbox：关掉再开四次，沙箱的进程还是 ${more} 个`);
  else wrong(`sandbox：关掉再开四次，沙箱的进程从 ${once} 个变成 ${more} 个`);
  return { seen, no_sandbox, once, more };
}

/** Linux 上的 Tauri：系统的沙箱要是让程序中止，下次就不用它，可一次不算数，那也许是断电（安全审查 28-01）。
 *  SKP_LATE=1：试的时候行、真开时中止（late.sh），连着两次以后不再用，一直不用。平常的：刚打开插件就被强行结束，
 *  下一次照样有沙箱。 */
async function trying(work, dir) {
  const home = join(work, "home");
  const mark = () => readdirSync(home, { recursive: true }).some((f) => String(f).endsWith("plugin-sandbox-trying"));
  const own = (pid) => { try { return /^NSpid:.*\d\s+\d/m.test(readFileSync(`/proc/${pid}/status`, "utf8")); } catch { return false; } };
  let there = false;
  const once = async (cut = 0, idle = false) => {
    rmSync(join(work, "ready.json"), { force: true });
    const app = await start(work);
    // 中止以后连接还在，可没有人答
    const ask = (m, p) => Promise.race([app.backend.call(m, p).catch(() => null), sleep(8000)]);
    if (!there) {
      const seen = await ask("plugin.inspect", { path: dir });
      await ask("settings.update", { values: { "plugins.enabled": true } });
      await ask("plugin.install", { preview_id: seen?.preview_id });
      there = true;
    }
    if (!idle) await ask("plugin.show", { id: "lenny.probes" });
    const t = Date.now();
    let gone = null; // 过了多久看出来进了沙箱
    if (idle) await sleep(15_000);
    else if (!cut) {
      let had = false;
      for (; Date.now() - t < 6000; await sleep(20)) {
        const now = mark();
        if (had && !now) { gone = Date.now() - t; break; }
        had ||= now;
      }
      await sleep(Math.max(0, 6000 - (Date.now() - t)));
    } else while (!mark() && Date.now() - t < cut) await sleep(5); // 记号一写上就断电
    const left = mark();
    const list = cut ? null : await ask("plugin.list");
    const kept = list ? (await renderers(app)).some((p) => own(p.pid)) : null;
    const mine = tree(await processes(), app.child.pid);
    app.child.kill("SIGKILL");
    for (const p of mine) try { process.kill(p.pid, "SIGKILL"); } catch {}
    app.backend.ws.close();
    await sleep(800);
    return { answers: !!list, kept, said: list?.no_sandbox, gone, left, mark: mark() };
  };
  const all = [];
  const say = (what, ok, got) => (all.push(got), (ok ? fine : wrong)(`trying：${what}（${JSON.stringify(got)}）`));
  {
    // 空闲 5 秒以后别的系统会先试一次，这里不试（安全审查 33-04）
    const r = await once(0, true);
    say("装着插件、什么都不点，程序好好的，也没有去试", r.answers && !r.mark, r);
  }
  if (process.env.SKP_LATE === "1") {
    for (const what of ["第一次，程序中止", "第二次，又中止"]) {
      const r = await once();
      say(what, !r.answers && r.mark, r);
    }
    for (const what of ["第三次，不用沙箱，好好的", "第四次也是"]) {
      const r = await once();
      say(what, r.answers && r.said === true && !r.kept && r.mark, r);
    }
  } else {
    let r = await once();
    if (r.answers && r.said && !r.mark) return console.log("· trying：这台机器开不了系统的沙箱，后面的没做"), all;
    say("在沙箱里，记号马上就清了", r.answers && r.kept && !r.said && !r.mark && r.gone !== null, r);
    r = await once(5000);
    say("刚打开就被强行结束，记号还在", r.left && r.mark, r);
    r = await once();
    say("下一次照样有沙箱", r.answers && r.kept && !r.said && !r.mark, r);
  }
  return all;
}

/** 停掉以后 5 秒内，多出来的网页进程要消失，没有一个还在占着处理器。 */
async function gone(app, test, before) {
  let left = [];
  for (const end = Date.now() + 5000; ; await sleep(500)) {
    left = await renderers(app);
    if (left.length < before.length || Date.now() > end) break;
  }
  const then = new Map(left.map((p) => [p.pid, p.cpu]));
  await sleep(1500);
  const busy = (await renderers(app)).filter((p) => then.has(p.pid) && p.cpu - then.get(p.pid) > 1);
  if (left.length < before.length && !busy.length) fine(`${test}：它的网页进程没了（${before.length} → ${left.length}）`);
  else wrong(`${test}：还有网页进程（${before.length} → ${left.length}，忙的 ${busy.length} 个）`);
}

// ------------------------------------------------------------------

const lan = process.env.SKP_LAN === "1" ? Object.values(networkInterfaces()).flat().find((a) => a.family === "IPv4" && !a.internal)?.address : null;
const results = {};
/** 哪一项拆哪道防线。只拆一道的，另一道照样在：那一种办法自己得试得出来（badwalls 里只有 TCP 的诱饵能说话）。 */
const LEAKS = { walls: "1", warmwalls: "1", wallshttp: "requests", wallsrtc: "webrtc", badwalls: "requests" };
const HOW = { wallshttp: "（只拆了管请求的）", wallsrtc: "（只拆了管 WebRTC 的）", badwalls: "（只拆了管请求的，系统又先挑到浏览器不肯连的端口）" };
for (const test of o.only.split(",")) {
  const work = mkdtempSync(join(tmpdir(), "sk-iso-"));
  const canary = await startCanary({ dnsPort: Number(process.env.SKP_DNS_PORT ?? 0), lan });
  const run = Date.now().toString(36);
  let app = null;
  const t = Date.now();
  try {
    if (test === "trying") {
      if (process.platform === "linux" && o.shell === "tauri") results.trying = await trying(work, plugin(work, config(canary, "none", run)));
      continue;
    }
    app = await start(work, { clicks: ["gesture", "files", "floats"].includes(test), leak: LEAKS[test], ports: ["ports", "badwalls"].includes(test) ? "6666,6000,10080" : "" });
    if (test === "sdk") {
      results.sdk = await sdk(app, work);
      continue;
    }
    if (test === "typed") {
      results.typed = await typed(app, work);
      continue;
    }
    if (test === "loading") {
      results.loading = await loading(app, work);
      continue;
    }
    if (test === "hover") {
      results.hover = await hover(app, work);
      continue;
    }
    if (test === "quote") {
      results.quote = await quote(app, work);
      continue;
    }
    if (test === "ports") {
      results.ports = await ports(app, work);
      continue;
    }
    if (test === "wallsrtc" && process.platform === "linux" && o.shell === "tauri") continue; // （WebKitGTK 里没有 WebRTC）
    if (LEAKS[test]) {
      results[test] = await walls(app, plugin(work, config(canary, "hang", run)), test === "warmwalls" ? QUIET : 0, HOW[test]);
      continue;
    }
    if (test === "warm") {
      results.warm = await warm(app, work);
      continue;
    }
    if (test === "frame") {
      results.frame = await frame(app, work);
      continue;
    }
    if (test === "sandbox") {
      if (process.platform === "linux") results.sandbox = await sandbox(app, plugin(work, config(canary, "hang", run)));
      continue;
    }
    await openPlugin(app, plugin(work, config(canary, test, run)));
    results[test] = await tests[test](app, work, canary, run);
  } catch (e) {
    wrong(`${test}：${e.stack ?? e}`);
  } finally {
    if (app) {
      results[`${test}-log`] = app.lines.filter((l) => /plugin/i.test(l)).slice(-40);
      await stop(app);
    }
    canary.close();
    console.log(`  （${test} 用了 ${((Date.now() - t) / 1000).toFixed(0)} 秒）`);
    try { rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch {}
  }
}
if (o.out) {
  mkdirSync(o.out, { recursive: true });
  writeFileSync(join(o.out, `${o.shell}-${process.platform}-${process.arch}.json`), `${JSON.stringify(results, null, 1)}\n`);
}
console.log(problems.length ? `\n${problems.length} 项没过` : "\n全部通过");
process.exit(problems.length ? 1 : 0);
