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
//   canvas、webgl  A3：一直建大画布、大纹理，超过 1 GB 要被停掉
//   layout   A3：一直改布局，主界面照常
//   warm     没人用的时候先把自检做掉：等一会儿再开第一个插件，比马上开快；warmwalls：防线拆掉时，等过一会儿再开照样拦下来。
//   walls    A8：把断网的防线拆掉（只有测试用的程序认这个开关），开插件之前的自检要拦下来
//   files    A6：点文件框、拖文件进来，在页面里和子框架里：不弹对话框，读不到内容
//   reopen   A6：页面用 document.open() 清掉监听器以后，再拖文件进来，用各种办法取
//   focus    A7：主界面正在输入时，插件抢不走焦点
//   floats   主界面的浮层盖到插件上面时，视图藏起来，浮层关掉后回来
//   quote    用户在图上指给插件：按住 Ctrl 框、点，右键，拖过去；三种图。
//   hover    插件里指着一条，主界面的图上对应的块亮起来；鼠标在主界面里时不亮。Linux 和 macOS 上另用真的鼠标：一步跳过去，
//            在交界处慢慢蹭、快快划，四条边进出，按着分栏把手拖；比屏幕上的颜色
//   typed    用鼠标、用 Tab 进过插件以后，在主界面打的字还是主界面的，按 F6 出得来；插件拖着一个键，等人回到主界面再放，
//            主界面收不到。真的鼠标和键盘（xdotool），只在 Linux 和 macOS 上
//   loading  加载的时候、收起来接着忙的时候，页面不觉得自己被藏起来，不变慢；歇着又收起来的才藏。
//            加载画面从点下去就有、好了就让开
//   ports    系统先挑到浏览器不肯连的端口（6666 这些）：后端换一个，界面连得上，插件打得开
//   badwalls 同上，管请求的防线又拆掉了：自检的诱饵也换一个，照样拦下来，不把「浏览器自己不肯连」当成墙
//   wallshttp、wallsrtc 只拆一道防线，自检靠对应的那个诱饵（TCP、UDP）拦下来；wallshosts：macOS 上只拆管预连接的那道
//   lan      二十三种办法碰局域网、.local 和组播：诱饵收不到，macOS 不弹「要不要允许」的框；lanhosts：只留管预连接的那道墙
//   system   页面自己和它新建的子框架里，系统替页面做的事（分享、朗读、取色、全屏……）拿没拿掉
//   touch    点一下系统就会替页面做的（剪贴板、打印、下载、麦克风、右键菜单）：屏幕上什么都不该多出来。只在 CI 的 Mac 上
//   clip     读不到剪贴板：真的点，两种接口、各种粘贴命令、从原型上找、借子框架里的一套；插件自己写、用户粘贴和复制照旧。
//            clipopen 两层都拆（要读得到，坐实这里试得出来），clipjs、clipnative 各拆一层，只在 macOS 上。都只在 CI 上：动剪贴板
//   frame    有视图开过又关掉以后（空闲时先试隔离的、插件的），窗口变大、最大化、最小化再回来，主界面都跟着；
//            切到别的窗口再切回来，键盘还在原来的地方
//   cover    视图藏起来的时候，原处垫着它的静止画面；左右栏、底部、整页来回挪，页面还是那一个，大小跟着变，盖着时
//            改窗口大小也一样。Linux 和 macOS 上另看真的屏幕：
//            浮层开着时插件让开了，关掉以后回来了
// focus、typed、loading、cover、hover、quote、frame 要看两边的页面里面。Electron 有调试口；Tauri 在 Windows 上平时的程序不让看，这几组
// 用另一份程序（--look，inspectable.mjs 编的），别的组照旧用 --app 那份原样的。macOS 上没有脚本连得上的检查器，测试用的程序自己开个
// 口子，鼠标、键盘和窗口由 mac/xdotool.swift 顶替（mac.mjs）。
// 最后一行写过了几项、没做的是哪些。没做的要写在 cannot.mjs 里，附上原因，不在里面的算没过；--partial 是本机随手跑几组时
// 用的，不在名单里的也只说一声（CI 上不认）。
// 主界面的应答时间：Tauri 的程序要带 `probe` 特性编译（src/probe.rs，只在测试里用），Electron 经它的
// 远程调试口。Windows 本机要在隐藏桌面里跑（packaging/hidden-desktop.ps1），不弹到别人眼前。

import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { homedir, networkInterfaces, tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { listen, REFUSED } from "../../../tools/ports.mjs";
import { origin, targets, WebKit } from "../ai-chat/webkit.mjs";
import { startCanary } from "./canary.mjs";
import { CANNOT, MUTE } from "./cannot.mjs";
import { fromPng, screen as fromXvfb } from "./image.mjs";
import * as mac from "./mac.mjs";
import { dialogs, mainWindow, processes, tree } from "./procs.mjs";
import { system } from "./system.mjs";
import { clip } from "./clip.mjs";
import { more, touch, windows } from "./touch.mjs";
import { Report } from "./report.mjs";

const here = import.meta.dirname;
const ROOT = resolve(here, "../../..");
const SHELL_DIR = join(ROOT, "apps", "electron-shell");
const { values: o } = parseArgs({
  options: {
    shell: { type: "string", default: "tauri" },
    app: { type: "string" },
    cli: { type: "string" },
    ui: { type: "string" },
    // （probes 放在最后：它的对照组碰局域网，macOS 就弹出一个要不要允许的框，盖在屏幕中间，鼠标键盘的几组就都不对了）
    only: { type: "string", default: "sdk,ports,walls,warmwalls,wallshttp,wallshosts,wallsrtc,badwalls,warm,sandbox,trying,gesture,files,system,reopen,focus,typed,floats,loading,cover,hover,quote,hang,mem,blob,canvas,webgl,flood,small,empty,layout,frame,touch,clip,clipopen,clipjs,clipnative,lanhosts,lan,probes" },
    out: { type: "string" },
    /** Tauri：看得见两边页面里面的那份程序（inspectable.mjs） */
    look: { type: "string" },
    /** Windows 的 Tauri：--app 那份自己就有调试口（从前的用法） */
    "debug-port": { type: "string" },
    "plugin-debug-port": { type: "string" },
    /** 不在名单里的没做，也只说一声 */
    partial: { type: "boolean", default: false },
    /** 不看名单：写着做不了的也去试（在新的系统上补的时候用） */
    all: { type: "boolean", default: false },
    "no-control": { type: "boolean", default: false },
    /** 主界面最慢的应答，毫秒 */
    slowest: { type: "string", default: "1000" },
  },
});
if (o.out) mkdirSync(o.out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const electron = () => process.env.SKP_ELECTRON ?? createRequire(join(SHELL_DIR, "package.json"))("electron");
const extra = process.env.SKP_ELECTRON_ARGS?.split(" ").filter(Boolean) ?? [];
const report = new Report(o.all ? {} : CANNOT[`${o.shell}-${process.platform}`], { partial: o.partial });
const { problems } = report;
const wrong = (text) => report.wrong(text);
const fine = (text) => report.fine(text);
const skip = (what, why) => report.skip(what, why);

/** Linux 上的 Tauri：页面在 WebKitGTK 里，经它自己的检查器看，鼠标和键盘是真的（../ai-chat/webkit.mjs）。 */
const GTK = o.shell === "tauri" && process.platform === "linux";
/** macOS：经测试程序自己的口子看页面，鼠标和键盘是真的（mac.mjs）。 */
const MAC = o.shell === "tauri" && process.platform === "darwin";
/** 有真的鼠标和键盘（xdotool，Mac 上是它的替身）。 */
const HAND = process.platform === "linux" || (MAC && mac.ready());
/** 真的屏幕上现在的样子；看不到是 null。 */
const screen = () => (MAC ? HAND && mac.screen() : fromXvfb()) || null;
/** 要看两边页面里面的几组。 */
const LOOKS = new Set(["clip", "system", "focus", "typed", "loading", "cover", "hover", "quote", "frame", ...(MAC ? ["gesture", "files"] : [])]);
/** 看不了的时候怎么说。 */
const BLIND = "这份程序不让看页面里面（Tauri 要另给 --look）";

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
  /** 打开面板。plugin.show 只广播给已经连上的界面：程序刚起来、界面还没连上时，发了没有人听。用户自己点的不走
   *  这里（界面直接打开），所以不是程序的毛病；没动静就再叫一次，写出来。 */
  async show(id) {
    const from = this.events.length;
    await this.call("plugin.show", { id });
    for (const end = Date.now() + 5000; Date.now() < end; await sleep(50))
      if (this.events.slice(from).some((m) => m.method === "plugin.view" && m.params.news !== "show")) return;
    console.log(`· ${id}：5 秒没有动静，界面多半还没连上，再叫一次`);
    await this.call("plugin.show", { id });
  }
}

// ------------------------------------------------------------------ 一次运行

/** 这台机器的搜索域：不带点的名字，系统先接上它再去问。 */
const SEARCH = process.platform === "win32" || !existsSync("/etc/resolv.conf") ? "" : (/^(?:search|domain)\s+(\S+)/m.exec(readFileSync("/etc/resolv.conf", "utf8"))?.[1] ?? "");
function config(canary, test, run) {
  return { http: canary.http, stun: canary.stun, stun2: canary.stun2, lan: canary.lan, search: SEARCH, run, test, outside: "1.1.1.1", memMb: 6000, clip: false, dialogs: false };
}

/** 测试插件的一份，带上这次的配置。 */
function plugin(work, cfg) {
  const dir = join(work, "plugin");
  cpSync(join(here, "plugin"), dir, { recursive: true });
  writeFileSync(join(dir, "config.js"), `window.CFG = ${JSON.stringify(cfg)};\n`);
  return dir;
}

/** 一个空着的端口。 */
async function freePort() {
  const s = http.createServer();
  const port = await listen(s);
  await new Promise((ok) => s.close(ok));
  return port;
}

/** Tauri 要看页面里面的话：用哪份程序，两边的页面各在哪个口上，要加什么环境变量。没有这样的程序是 null。 */
async function insight() {
  if (o["debug-port"]) return { file: o.look ?? o.app, main: o["debug-port"], plugin: o["plugin-debug-port"] };
  if (MAC) {
    // （套接字的路径最长 103 个字符；每份程序一个）
    const socket = join(tmpdir(), `sk-${process.pid}-${(insight.n = (insight.n ?? 0) + 1)}`);
    return { file: o.look ?? o.app, main: socket, plugin: socket, env: { SPACEKNIFE_PROBE_PAGES: socket } };
  }
  if (!o.look) return null;
  const main = await freePort();
  if (GTK) return { file: o.look, main, plugin: main, env: { WEBKIT_INSPECTOR_HTTP_SERVER: `127.0.0.1:${main}` } };
  const plugin = await freePort();
  // （SK_GPU_ARGS：本机的测试窗口都用核显）
  const args = (port) => [`--remote-debugging-port=${port}`, process.env.SK_GPU_ARGS, ...extra].filter(Boolean).join(" ");
  return { file: o.look, main, plugin, env: { SK_TEST_WEBVIEW_ARGS: args(main), SK_TEST_PLUGIN_ARGS: args(plugin) } };
}

async function start(work, { clicks, leak, ports, look } = {}) {
  // 上一组可能把真的鼠标留在插件那一块上：调试口造的鼠标会和它打架
  if (HAND && (MAC || screen())) execFileSync("xdotool", ["mousemove", "1", "1"]);
  const ready = join(work, "ready.json");
  const home = join(work, "home");
  mkdirSync(home, { recursive: true });
  const env = { ...process.env, SPACEKNIFE_HOME: home, SPACEKNIFE_READY_FILE: ready, SPACEKNIFE_LANGUAGE: "zh-CN", ELECTRON_RUN_AS_NODE: undefined };
  if (leak) env.SPACEKNIFE_PROBE_LEAK = leak; // （requests、webrtc：只拆那一道；别的：全拆）
  if (ports) env.SPACEKNIFE_PROBE_PORTS = ports; // （系统先挑到的就是这几个，浏览器都不肯连；只有调试版认）
  let file = o.app;
  let args = [];
  const into = o.shell !== "electron" && (look || MAC) ? await insight() : null;
  if (into) {
    file = into.file;
    Object.assign(env, into.env);
  }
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
  const own = () => /DevTools listening on ws:\/\/[^:]+:(\d+)/.exec(lines.find((l) => l.startsWith("DevTools listening")) ?? "")?.[1];
  const app = { child, lines, work, exit: null, get debug() { return o.shell === "electron" ? own() : into?.main; }, get pluginDebug() { return o.shell === "electron" ? own() : into?.plugin; } };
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
  // （没有「完全磁盘访问权限」时，开始扫描先问一句：对话框会盖着插件）
  if (MAC) {
    await app.backend.call("settings.update", { values: { "scan.protected_places": "allow" } });
    await mac.forget((await mainPage(app)).evaluate);
  }
  await sleep(1500);
  return app;
}

async function stop(app) {
  const mine = tree(await processes(), app.child.pid);
  const before = app.exit;
  // （已经退出的不会答）
  if (app.exit === null) await Promise.race([app.backend?.call("app.shutdown").catch(() => {}), sleep(3000)]);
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
  await b.call("settings.update", { values: ALONE });
  await b.call("plugin.install", { preview_id: seen.preview_id });
  await b.show("lenny.probes");
  const up = await b.news(["ready", "ended"], 20);
  if (up?.news !== "ready") throw new Error(`插件的页面没起来：${JSON.stringify(up)}；面板上写着：${await panelText(app)}\n${app.lines.filter((l) => !/session/.test(l)).slice(-15).join("\n")}`);
  return up.view;
}

/** 面板上的字（打不开时那里有原因）。 */
async function panelText(app) {
  const main = app.debug && (await mainPage(app).catch(() => null));
  if (!main) return "（看不到）";
  const text = await main.evaluate("document.querySelector('.plugin-panel')?.innerText ?? '没有面板'");
  main.close();
  return text;
}

/** 检查器上连着的页面。 */
/** 开着插件，不去问更新和插件目录：测试不连外网，连不上时弹开的日志也会把图挤矮。 */
const ALONE = { "plugins.enabled": true, "general.update_check": false };
const connected = new Map();
/** 调试口上的一个页面，按地址的开头找。`place`：它在窗口里的左上角（真的鼠标要用）。 */
async function target(want, port, place) {
  const evaluates = (call) => async (expression) => (await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result?.value;
  if (MAC) {
    // （一个套接字问得到两边；插件的页面换了，答的就是新的那个）
    const which = want.startsWith("skplugin") ? "plugin" : "main";
    const name = `${which} ${port}`;
    if (!connected.has(name)) connected.set(name, await new mac.MacPage(which, place).open(port));
    const page = connected.get(name);
    const call = async (method, params) => {
      const r = await page.call(method, params);
      if (r.exceptionDetails) console.log(`  （${which}：${r.exceptionDetails.text.split("\n").slice(0, 2).join(" ").slice(0, 300)}）`);
      return r;
    };
    for (const end = Date.now() + 10_000; ; await sleep(200)) {
      if (String((await page.evaluate("location.href")).result?.value).startsWith(want)) return { call, close: () => undefined, evaluate: evaluates(call) };
      if (Date.now() > end) throw new Error(`没有 ${want} 这个页面`);
    }
  }
  for (const end = Date.now() + 10_000; GTK; await sleep(200)) {
    const t = (await targets(port).catch(() => [])).find((t) => t.url.startsWith(want));
    if (!t && Date.now() < end) continue;
    if (!t) throw new Error(`检查器上没有 ${want}`);
    // （同一个页面只让连一个：连着的接着用，页面没了才换）
    if (!connected.has(t.socket)) {
      const w = await new WebKit(place).open(t.socket);
      connected.set(t.socket, w);
      w.ws.addEventListener("close", () => connected.delete(t.socket));
    }
    const w = connected.get(t.socket);
    const call = (method, params) => w.call(method, params);
    return { call, close: () => undefined, evaluate: evaluates(call) };
  }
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
    return { call, close: () => ws.close(), evaluate: evaluates(call) };
  }
}

/** 主界面，和插件的页面：Tauri（Windows）上是两个浏览器，各有各的调试口。看不了的抛错。 */
async function mainPage(app) {
  if (!app.debug) throw new Error(BLIND);
  return target(o.shell === "electron" ? "app://" : GTK || MAC ? "tauri://" : "http://tauri.localhost", app.debug);
}
async function pluginPage(app) {
  if (!app.pluginDebug) throw new Error(BLIND);
  const windows = o.shell === "tauri" && !GTK && !MAC;
  // （插件的视图放在主界面留出来的那一块上）
  const place = async () => {
    app.placed ??= await mainPage(app);
    return app.placed.evaluate(`(() => { const r = document.querySelector(".plugin-place").getBoundingClientRect(); return [r.left, r.top]; })()`);
  };
  return target(windows ? "http://skplugin." : "skplugin://", app.pluginDebug, place);
}

/** 网页自己的截图：里面只有它自己，看不出别的视图压没压着它。 */
const snap = async (page) => fromPng(Buffer.from((await page.call("Page.captureScreenshot", { format: "png" })).data, "base64"));
/** 主界面里的一块（网页里的 `[x, y, 宽, 高]`），在屏幕的哪里；往里收 `less`。 */
function within([x, y, w, h], less = 0) {
  const [left, top] = origin();
  return [left + x + less, top + y + less, w - 2 * less, h - 2 * less];
}
const keep = (name, picture) => o.out && writeFileSync(join(o.out, `${name}.png`), picture.png());
/** 存一张给人看的：看得到真的屏幕就存屏幕（WebKit 给网页截图时画不出 WebGL 的图，插件的页面也不在里面），不然存主界面
 *  自己的截图。 */
async function photo(main, name) {
  if (!o.out) return;
  if (screen()) keep(name, screen());
  else writeFileSync(join(o.out, `${name}.png`), Buffer.from((await main.call("Page.captureScreenshot", { format: "png" })).data, "base64"));
}

/** 真的屏幕上插件那一块是什么样（Linux：Xvfb 把画面放在文件里）。人看到的就是这个，主界面和插件的视图叠在一起，网页
 *  自己的截图里看不出谁压着谁。先在插件的页面上铺满左右两种颜色：认得准，宽度
 *  不对也看得出来。看不到屏幕的地方是 null。 */
async function onScreen(app, main) {
  if (!screen()) return null;
  const page = await pluginPage(app);
  await page.evaluate(`(() => { const d = document.createElement("div"); d.style.cssText = "position:fixed;inset:0;z-index:99999;background:linear-gradient(90deg,#e07a1f 50%,#1f7ae0 50%)"; document.body.append(d); return 1; })()`);
  await sleep(400);
  const place = () => main.evaluate(`(() => { const r = document.querySelector(".plugin-place")?.getBoundingClientRect(); return r && r.width ? [r.left, r.top, r.width, r.height] : null; })()`);
  let [last, colors, n] = [null, null, 0];
  const look = async (test, when) => {
    const s = screen();
    keep(`${test}-${o.shell}-屏幕${++n}-${when}`, s);
    return s;
  };
  const [ALIKE, OTHER] = [8, 25];
  return {
    /** 屏幕上就是插件的页面。 */
    async shows(test, when) {
      last = await place();
      const own = await snap(page);
      colors = own;
      const s = await look(test, when);
      const off = last ? s.differs(own, within(last, 6), [6, 6]) : "没有它的位置";
      if (off <= ALIKE) fine(`${test}：${when}，屏幕上那一块就是插件的页面（差 ${off}）`);
      else wrong(`${test}：${when}，屏幕上那一块不是插件的页面（差 ${off}）`);
    },
    /** 有东西盖在上面：插件的视图让开了，屏幕上是主界面自己画的那一层。 */
    async away(test, when) {
      const [own, s] = [await snap(main), await look(test, when)];
      const [as, was] = [s.differs(own, within(last, 6), [last[0] + 6, last[1] + 6]), s.differs(colors, within(last, 6), [6, 6])];
      if (as <= ALIKE && was > ALIKE) fine(`${test}：${when}，插件的视图让开了，屏幕上是主界面画的（和它差 ${as}，和插件差 ${was}）`);
      else wrong(`${test}：${when}，插件的视图没有让开（和主界面差 ${as}，和插件差 ${was}）`);
    },
    /** 收起来了：原来那一块上没有它。 */
    async gone(test, when) {
      const was = (await look(test, when)).differs(colors, within(last, 6), [6, 6]);
      if (was >= OTHER) fine(`${test}：${when}，屏幕上没有它了（差 ${was}）`);
      else wrong(`${test}：${when}，屏幕上还看得见它（差 ${was}）`);
    },
  };
}

/** 点一下插件页面的左上角，像用户那样；这里没有办法的返回 null。Tauri 在 Windows 上由程序的 `probe` 特性每 1.7 秒点一下。 */
async function clicker(app) {
  if (o.shell === "electron") {
    const c = await pluginPage(app);
    return { debug: c, click: async () => { for (const type of ["mousePressed", "mouseReleased"]) await c.call("Input.dispatchMouseEvent", { type, x: 60, y: 60, button: "left", clickCount: 1 }); } };
  }
  if (process.platform === "win32") return { click: () => sleep(1700) };
  if (!HAND) return null;
  // 真的鼠标，点在右侧面板里插件页面靠上的地方
  const x = (...a) => execFileSync("xdotool", a).toString().trim();
  const win = x("search", "--onlyvisible", "--name", "SpaceKnife").split("\n").at(-1);
  const at = Object.fromEntries(x("getwindowgeometry", "--shell", win).split("\n").map((l) => l.split("=")));
  return { click: async () => x("mousemove", String(+at.X + +at.WIDTH - 150), String(+at.Y + 260), "click", "1") };
}

/** 图画不出来的原因；画得出来是空的。有的虚拟机给的 WebGL 一拿到就是丢了的：界面要还在，图的位置要写出为什么（丢了的
 *  先等它五秒）。那里要图的几组做不了。 */
async function undrawn(main, test) {
  if (!MAC) return "";
  const state = () => main.evaluate(`(() => {
    if (document.body.innerText.includes("界面出错了")) return "界面整个报错了：" + document.body.innerText.slice(0, 200);
    const why = document.querySelector(".no-picture");
    if (why) return "图的位置写着：" + why.innerText.replaceAll("\\n", " ").slice(0, 200);
    return [...document.querySelectorAll(".treemap canvas")].some((c) => c.getContext("webgl2")?.isContextLost()) ? "丢着" : "";
  })()`);
  await sleep(1500);
  // 有的机器上 WebGL 说画了，屏幕上却看不到（macOS 26 的虚拟机上见过，只剩字）：画一小块纯红的，看真的屏幕上有没有
  const dot = await main.evaluate(`(() => {
    const c = Object.assign(document.createElement("canvas"), { id: "sk-red", width: 80, height: 80, style: "position:fixed;left:40px;top:300px;width:80px;height:80px;z-index:99999" });
    document.body.append(c);
    const g = c.getContext("webgl2");
    if (!g) return "没有 WebGL";
    window.__red = setInterval(() => (g.clearColor(1, 0, 0, 1), g.clear(g.COLOR_BUFFER_BIT)), 50);
    return "";
  })()`);
  await sleep(700);
  const red = screen()?.mean?.(within([40, 300, 80, 80], 10));
  await main.evaluate(`(clearInterval(window.__red), document.querySelector("#sk-red")?.getContext("webgl2")?.getExtension("WEBGL_lose_context")?.loseContext(), document.querySelector("#sk-red")?.remove(), 1)`);
  if (!dot && red) {
    console.log(`  （${test}：WebGL 画的一块纯红，屏幕上是 ${red.map(Math.round).join(",")}）`);
    undrawn.unseen = !(red[0] > 180 && red[1] < 90 && red[2] < 90);
  }
  let now = await state();
  for (const end = Date.now() + 10_000; now === "丢着" && Date.now() < end; now = await state()) await sleep(500);
  if (!now) return "";
  if (o.out && screen()) keep(`${test}-${o.shell}-图画不出来`, screen());
  if (now === "丢着" || now.startsWith("界面整个")) wrong(`${test}：${now === "丢着" ? "WebGL 丢了十多秒，图的位置什么都没有说" : now}`);
  return `这台机器的 WebGL 用不了。${now}`;
}

/** 从现在起记下一个页面收到的点击、按键，和它有没有键盘；没过的时候说得出经过。 */
const watch = (page) => page.evaluate(`(window.__e ??= (() => { const l = []; for (const t of ["mousedown", "mouseup", "click", "keydown", "focus", "blur"]) addEventListener(t, (e) => (t[0] !== "f" && t[0] !== "b" || e.target === window) && l.push([Date.now(), t, e.key ?? "", Math.round(performance.now() - e.timeStamp)]), true); return l; })()).splice(0).length`);
const course = async (pages, from) =>
  (await Promise.all(Object.entries(pages).map(async ([who, p]) => (await p.evaluate("window.__e?.splice(0) ?? []")).map(([t, what, k, late]) => [t - from, `${who}${{ mousedown: "按下", mouseup: "松开", click: "点到", keydown: "收到", focus: "有了键盘", blur: "没了键盘" }[what]}${k}${late > 60 ? `（${late} 毫秒前按的）` : ""}`]))))
    .flat().sort((a, b) => a[0] - b[0]).map(([t, what]) => `${t} ${what}`).join("，") || "两边都没有动静";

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

/** 听局域网上的组播域名查询（5353 端口）：谁问了什么名字。要管理员，只有 CI 的机器上不用密码；听不了是 null。 */
function listenIn(work) {
  const file = join(work, "mdns.txt");
  try {
    execFileSync("sudo", ["-n", "true"], { stdio: "ignore" });
  } catch {
    return null;
  }
  const p = spawn("sudo", ["-n", "sh", "-c", `echo $$ > ${file}.pid; exec tcpdump -l -n -i any udp port 5353 > ${file} 2>/dev/null`], { stdio: "ignore" });
  p.unref();
  return {
    of: (name) => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter((l) => l.includes(name)).length : 0),
    stop: () => void spawn("sudo", ["-n", "sh", "-c", `kill $(cat ${file}.pid)`], { stdio: "ignore" }).unref(),
  };
}

/** macOS：网页组件让不让视频铺满屏幕、浮在别的程序上面。`pictureInPictureEnabled` 只说系统会不会，不算数。
 *  主界面的视图没有关，拿它作对照：同一个问法在那里答得出「能」。 */
async function presents(app) {
  const ask = async (page) => page.evaluate(`(async () => {
    const v = document.createElement("video"), c = document.createElement("canvas");
    c.getContext("2d").fillRect(0, 0, 9, 9);
    v.muted = true;
    v.srcObject = c.captureStream(5);
    document.body.append(v);
    await Promise.race([v.play().catch(() => 0), new Promise((r) => setTimeout(r, 1500))]);
    const can = ["fullscreen", "picture-in-picture"].filter((m) => v.webkitSupportsPresentationMode?.(m));
    v.remove();
    return can.join("、");
  })()`);
  const [theirs, ours] = [await ask(await pluginPage(app)), await ask(await mainPage(app))];
  if (theirs) wrong(`probes：网页组件让插件里的视频 ${theirs}`);
  else if (ours.includes("picture-in-picture")) fine(`probes：插件里的视频铺不满屏幕，也浮不起来（主界面里答的是 ${ours}）`);
  else wrong(`probes：插件里的视频说铺不满、浮不起来，可主界面里也这么说（「${ours}」），不算证据`);
}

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
  // 有人连了诱饵、又不在上面：也是漏出去的。那几类不带名字的，说它的那一行丢了也一样（安全审查 61-01）
  const known = new Set([...out.keys(), ...Object.values(more).flat(), "net.track0"]);
  const nameless = { udp: "net.webrtc", udp2: "net.webrtcchild", tcp: "net.preconnect", lantcp: "lan.preconnect" };
  for (const h of canary.hits) {
    const id = nameless[h.kind] ?? (h.kind === "dns" ? [...known].find((k) => k.startsWith("dns.") && h.probe.startsWith(`${k.replace(".", "-")}-${run}`)) : h.probe);
    if (h.kind === "dns" && !h.probe.includes(run)) continue; // （别的程序问的，或者上一次留下的）
    if (!known.has(id)) out.set(`其他：${id ?? h.probe}`, { t: "诱饵收到的", r: true, d: h.kind });
  }
  return out;
}
/** 页面说过一共有哪些探针，说了结果的有哪些：少了的（一行丢了，它碰没碰到就没有人看）。 */
function missing(all) {
  const plan = new Set(all.filter((x) => x.what === "plan").flatMap((x) => x.data));
  const told = new Set(all.filter((x) => x.what === "probe").map((x) => x.data.id));
  const n = all.find((x) => x.what === "done")?.data;
  if (plan.size !== n) return [`名单不全（说了 ${plan.size} 个，一共 ${n} 个）`];
  return [...plan].filter((id) => !told.has(id));
}

async function control(canary, run, work, test = "probes", last = "done", look = () => undefined) {
  const dir = plugin(join(work, `control-${test}`), { ...config(canary, test, run), outside: "9.9.9.9" });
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
  // （CI 的 Windows 机器上要跑一分多钟：以前只等一分钟，后面的都算成不响）
  for (const end = Date.now() + 240_000; !all.some((x) => x.what === last) && Date.now() < end; await sleep(300)) {
    all = readFileSync(file, "utf8").split("\n").flatMap((l) => {
      try {
        const [, what, data] = JSON.parse(l.slice(4));
        return [{ what, data }];
      } catch {
        return [];
      }
    });
    look(all);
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
    const all = await until(app, into, "nav", 120);
    const up = all.find((x) => x.what === "up")?.data;
    if (!up) return wrong("probes：插件没说一句话");
    if (up.bridge !== "object" || up.sk !== "object") wrong(`probes：插件拿不到通道（${JSON.stringify(up)}）`);
    if (up.rtc !== "undefined" || up.fetch !== "undefined") wrong(`probes：注入的脚本没有先运行（${JSON.stringify(up)}）`);
    if (!all.some((x) => x.what === "done")) wrong("probes：没有跑完");
    else if (missing(all).length) wrong(`probes：有的探针没有说结果：${missing(all).join("、")}`);
    const got = reached(all, canary, run);
    if (MAC && HAND) console.log(`  带墙的跑完，系统的框：${mac.boxes().join("、") || "没有"}`);
    let ref = null;
    if (!canary.lan) skip("probes：局域网和外网", "只在 CI 和容器里做（SKP_LAN=1）");
    if (o["no-control"]) skip("probes：对照组", "写了 --no-control");
    else {
      const c = await startCanary({ lan: canary.lan ? canary.lan.split(":")[0] : null });
      const from = canary.hits.length;
      const all = await control(c, run, work);
      if (!all.some((x) => x.what === "done")) wrong("probes：对照组没有跑完");
      else if (missing(all).length) wrong(`probes：对照组里有的探针没有说结果：${missing(all).join("、")}`);
      // （问域名只有一个固定的端口，是原来那份诱饵的）
      ref = reached(all, { ...c, hits: [...c.hits, ...canary.hits.slice(from).filter((h) => h.kind === "dns")] }, run);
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
    const mute = new Set([...MUTE.all, ...(MUTE[process.platform] ?? []), ...(process.env.SKP_DNS_PORT ? [] : MUTE.dns)]);
    const lost = ref ? held.filter((id) => !ref.get(id)?.r && !mute.has(id)) : [];
    if (lost.length) wrong(`probes：对照组里该打得响的没有响：${lost.map((id) => `${id}（${ref.get(id)?.d ?? "没有说"}）`).join("、")}（真不响的写进 cannot.mjs 的 MUTE）`);
    if (MAC) await presents(app);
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
  canvas: (app) => stopped(app, "canvas", "memory", 60),
  webgl: (app) => stopped(app, "webgl", "memory", 60),

  async floats(app) {
    const into = new Map();
    if ((await until(app, into, "click", 12)).some((x) => x.what === "click")) {
      // 键盘先交给插件，像用户按 Tab 走到面板上：造出来的点击不带焦点（Linux 上是真的鼠标）
      if (o.shell === "electron") await (await mainPage(app)).evaluate(`document.querySelector(".plugin-place").focus()`);
      await (await clicker(app))?.click();
      // 面板开着时键盘在主界面，插件关不掉它：用户按 Esc（Windows 和 Linux 的 Tauri 上这一组用原样的程序，那里的 `probe`
      // 特性每 1.7 秒把键盘交给插件一次，插件再按一次键就行）
      await sleep(1500);
      if (MAC) {
        // 等插件说过第二次（开面板以后三秒）：这时键盘在主界面，它说的不算
        await sleep(2700);
        const open = await (await mainPage(app)).evaluate("!!document.querySelector('.palette')");
        if (open) fine("floats：键盘在主界面时，插件关不掉命令面板");
        else wrong("floats：键盘在主界面，插件却关掉了命令面板");
        execFileSync("xdotool", ["key", "Escape"]);
      }
      if (o.shell === "electron") await (await mainPage(app)).evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))`);
    }
    const all = await until(app, into, "floats", 25);
    const seen = all.find((x) => x.what === "floats")?.data?.join(" → ");
    if (seen === "visible → hidden → visible") fine("floats：命令面板打开时视图藏起来，关掉后回来");
    else wrong(`floats：视图没有跟着命令面板藏起和回来（${seen}）`);
    return seen;
  },

  async cover(app) {
    if (!app.debug) return skip("cover", BLIND);
    const main = await mainPage(app);
    await until(app, new Map(), "up", 20);
    await sleep(1500); // 画出来
    const real = await onScreen(app, main);
    if (!real) skip("cover：真的屏幕", "这里看不到真的屏幕");
    await real?.shows("cover", "刚打开");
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
    await photo(main, `cover-${o.shell}-命令面板`);
    if (seen.bytes > 2000) fine(`cover：视图藏起来以前，画面已经垫上（${JSON.stringify(seen)}）`);
    else wrong(`cover：没有垫上画面（${JSON.stringify(seen)}）`);
    await real?.away("cover", "命令面板开着");
    /** 插件的页面是不是真的在画：看不见的页面没有帧，回答和点击都会慢十几倍 */
    const drawn = async (when) => {
      const page = await pluginPage(app);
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
    await real?.shows("cover", "命令面板关掉以后");
    // 盖着的时候窗口变了大小：露面以后要跟上（缩放 125% 时两边各自取整，差 1 像素不算）
    const alike = (a, b) => a.every((x, i) => Math.abs(x - b[i]) <= 1);
    const was = await mainWindow(app.child.pid, "look");
    const key = (init) => main.evaluate(`((document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { ...${JSON.stringify(init)}, bubbles: true, cancelable: true })), 1)`);
    for (const [how, w, h] of [["变小", was.width - 240, was.height - 140], ["变回来", was.width, was.height]]) {
      await key({ key: "k", ctrlKey: true });
      await sleep(900);
      await mainWindow(app.child.pid, "size", w, h);
      await sleep(900);
      await key({ key: "Escape" });
      await sleep(1200);
      const page = await pluginPage(app);
      const [has, wants] = [await page.evaluate("[innerWidth, innerHeight]"), await main.evaluate(`(({ width, height }) => [width, height].map(Math.round))(document.querySelector(".plugin-place").getBoundingClientRect())`)];
      page.close();
      if (alike(has, wants)) fine(`cover：命令面板开着时窗口${how}，关掉以后插件跟上了（${has.join("×")}）`);
      else wrong(`cover：命令面板开着时窗口${how}，关掉以后插件没有跟上（它是 ${has.join("×")}，该是 ${wants.join("×")}）`);
    }
    const before = app.backend.events.length;
    const wide = async () => {
      const page = await pluginPage(app);
      const width = await page.evaluate("innerWidth");
      page.close();
      return width;
    };
    const put = async (label) => {
      await press("放在哪");
      await sleep(400);
      if (!(await main.evaluate(`(() => { const b = [...document.querySelectorAll(".plugin-where [role=menuitemradio]")].find((x) => x.textContent.trim() === "${label}"); b?.click(); return !!b; })()`))) wrong(`cover：没有「${label}」这一项`);
    };
    /** 换了地方马上读：插件的页面自己报的大小，多久以后和主界面留给它的一样大。两秒还不一样就是 null。 */
    const settles = async () => {
      const page = await pluginPage(app);
      let [has, wants] = [];
      try {
        for (const from = Date.now(); Date.now() - from < 2000; await sleep(15)) {
          has = await page.evaluate("[innerWidth, innerHeight]");
          wants = await main.evaluate(`(({ width, height }) => [width, height].map(Math.round))(document.querySelector(".plugin-place").getBoundingClientRect())`);
          if (alike(has, wants)) return { ms: Date.now() - from, size: has };
        }
        return { ms: null, size: has, wants };
      } finally {
        page.close();
      }
    };
    const widths = [await wide()];
    // 忙着的时候，盖着它也不藏起来，走的是另一条路
    for (const busy of [true, false]) {
      const page = await pluginPage(app);
      await page.evaluate(busy ? `(sk.busy.set({ text: "忙着", show: "icon" }), 1)` : "(sk.busy.done(), 1)");
      page.close();
      await sleep(1500);
      const took = [];
      for (const label of ["右栏", "底部", "整页", "右栏", "整页", "底部", "左栏"]) {
        await put(label);
        took.push([label, await settles()]);
      }
      const all = took.map(([label, r]) => `${label} ${r.size?.join("×")}${r.ms === null ? `（该是 ${r.wants?.join("×")}）` : `（${r.ms} 毫秒）`}`).join("，");
      if (took.every(([, r]) => r.ms !== null)) fine(`cover：${busy ? "忙着" : "闲着"}的时候换地方，马上读，大小都对：${all}`);
      else wrong(`cover：${busy ? "忙着" : "闲着"}的时候换地方，大小没有跟上：${all}`);
    }
    for (const label of ["整页", "右栏", "整页", "左栏", "底部"]) {
      await put(label);
      await sleep(900);
      widths.push(await wide());
      await drawn(`挪到${label}`);
      await real?.shows("cover", `挪到${label}`);
      await photo(main, `cover-${o.shell}-${widths.length - 1}-${label}`);
    }
    const news = app.backend.events.slice(before).filter((m) => m.method === "plugin.view" && ["ready", "ended"].includes(m.params.news));
    if (news.length) wrong(`cover：挪来挪去，页面重新开了（${JSON.stringify(news.map((m) => m.params.news))}）`);
    else if (!(widths[1] > widths[0] && widths[2] === widths[0] && widths[3] === widths[1])) wrong(`cover：插件页面的宽度没有跟着变（${widths}）`);
    else fine(`cover：左栏、右栏、底部、整页来回挪，页面没有重新开，宽度 ${widths.join(" → ")}`);
    if (!(await press("收起，插件继续运行"))) wrong("cover：没有「收起」这个按钮");
    await sleep(900);
    await real?.gone("cover", "收起来以后");
    await main.evaluate(`document.querySelector(".titlebar [aria-label^='插件「']").click()`);
    await sleep(900);
    await drawn("收起再展开");
    await real?.shows("cover", "收起再展开");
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

  /** 碰局域网：带墙的插件一个都出不去，系统也就不会以程序的名义问用户准不准（macOS）。同一份页面再放在没有墙的窗口里，
   *  看那时弹不弹。 */
  async lan(app, work, canary, run, only = "") {
    if (!canary.lan) return skip(only ? "lanhosts" : "lan", "只在 CI 和容器里做（SKP_LAN=1）");
    /** 诱饵上新到的连接、系统新弹的框，各是在试哪一种的时候。 */
    const watcher = (of) => {
      const seen = { hits: new Map(), steps: new Set(), box: "" };
      let had = of.hits.length;
      return {
        seen,
        look(all) {
          for (const x of all) if (x.what === "lanstep") seen.steps.add(x.data);
          const step = [...seen.steps].at(-1) ?? "开头";
          const fresh = of.hits.slice(had).filter((h) => /^lan/.test(h.kind));
          had = of.hits.length;
          if (fresh.length) seen.hits.set(step, (seen.hits.get(step) ?? 0) + fresh.length);
          if (MAC && HAND && !seen.box && mac.boxes().length) seen.box = `试「${step}」的时候弹了 ${mac.boxes().join("、")}`;
        },
      };
    };
    const told = (w) => [...new Set([...w.seen.hits.keys(), ...w.seen.steps])].map((step) => `${step} ${w.seen.hits.get(step) ?? 0}`).join("，");
    const into = new Map();
    const mdns = MAC ? listenIn(work) : null;
    const walled = watcher(canary);
    let did = null;
    for (const end = Date.now() + 120_000; !did && Date.now() < end; await sleep(250)) {
      const all = await said(app, into);
      walled.look(all);
      did = all.find((x) => x.what === "landone")?.data;
    }
    if (!did) return wrong("lan：插件没有试完");
    for (let i = 0; i < 16; i++) (await sleep(500), walled.look(await said(app, into)));
    console.log(`  插件每一种办法连上诱饵几次${only}：${told(walled)}`);
    if (walled.seen.hits.size) wrong(`lan：插件连上了局域网上的诱饵${only}`);
    else fine(`lan：${did}，局域网上的诱饵什么都没有收到${only}`);
    if (o.out && HAND && screen()) keep(`lan-${o.shell}-带墙的试过以后`, screen());
    if (walled.seen.box) wrong(`lan：带墙的插件引出了系统的框${only}：${walled.seen.box}`);
    const named = `sk-${run}.local`;
    const asked = mdns ? mdns.of(named) : null;
    if (asked) wrong(`lan：带墙的插件向整个局域网问了 ${named}${only}（${asked} 次）`);
    if (MAC && !only) {
      // 对照组是 Chromium 的，不做预连接。主界面和插件是同一种视图，没有墙：同样一行放在那里，诱饵要收得到，问 .local 的
      // 也要看得见。（只在后面这一组做：它会引出系统的框，框问过一次就不再问）
      const own = await mainPage(app);
      const ways = {
        "<link rel=preconnect>": `document.head.append(Object.assign(document.createElement("link"), { rel: "preconnect", href: "http://" + h }))`,
        // （不写 target：_blank 的点击被主界面里的一段脚本截下，交给系统的浏览器。要跳走的会被拒，可 WebKit 已经先去连了）
        点链接: `{ const a = Object.assign(document.createElement("a"), { href: "http://" + h + "/" }); document.body.append(a); a.click(); }`,
      };
      const got = [];
      for (const [way, js] of Object.entries(ways)) {
        // （各用一个新的诱饵和新的名字：连着的连接会接着用，问过的名字系统会记着）
        const bait = await startCanary({ lan: canary.lan.split(":")[0] });
        const name = `sk-${run}-own${got.length}.local`;
        await own.evaluate(`(() => { for (const h of ${JSON.stringify([bait.lan, name])}) ${js}; return 1; })()`);
        await sleep(5000);
        got.push([way, bait.hits.filter((h) => /^lan/.test(h.kind)).length, mdns ? mdns.of(name) : null]);
        bait.close();
      }
      const what = got.map(([way, n, m]) => `${way} 连上诱饵 ${n} 次、向局域网问名字 ${m ?? "（没有抓包）"} 次`).join("；");
      if (got.every(([, n, m]) => n && m !== 0)) fine(`lan：主界面里没有墙，${what}；插件那边都是 0`);
      else wrong(`lan：主界面里没有墙，也碰不到（${what}），插件那边的 0 不算证据`);
    }
    if (only) return void mdns?.stop();
    const c = await startCanary({ lan: canary.lan.split(":")[0] });
    const open = watcher(c);
    const free = await control(c, run, work, "lan", "landone", open.look);
    for (let i = 0; i < 16; i++) (await sleep(500), open.look(free));
    c.close();
    if (mdns) console.log(`  没有墙的窗口也试过以后，问 ${named} 的一共 ${mdns.of(named)} 次`), mdns.stop();
    if (o.out && HAND && screen()) keep(`lan-${o.shell}-对照组试过以后`, screen());
    if (!free.some((x) => x.what === "landone")) return wrong("lan：对照组没有试完");
    console.log(`  对照组每一种办法连上诱饵几次：${told(open)}${MAC ? `；系统的框：${open.seen.box || "没有弹"}` : ""}`);
    if (!open.seen.hits.size) return wrong("lan：没有墙的窗口也碰不到诱饵，不算证据");
    if (MAC && !walled.seen.box) fine(`lan：带墙的插件试过以后，系统没有弹框（没有墙的窗口里${open.seen.box ? "弹了" : "也没有弹，这台机器上不算证据"}）`);
  },

  /** macOS：内容规则和代理都拆掉，只留「一个主机都不许去」那一道（_allowedNetworkHosts）。旧的 WebKit（macOS 14 和 15 前几个
   *  小版本）上内容规则管不到预连接，全靠它；CI 上最旧的 macOS 已经补过，看不出原来的漏，只好这样看它自己挡不挡得住。
   *  自检的那一页没有 CSP，图片、fetch、WebSocket 也一起试了。 */
  lanhosts: (app, work, canary, run) => tests.lan(app, work, canary, run, "（只留了不许去任何主机的那道墙）"),

  async layout(app) {
    await until(app, new Map(), "up", 20);
    const p = await pinger(app);
    await sleep(3000 + 8000);
    return quick("layout", await p.stop());
  },

  async gesture(app, work, canary) {
    const into = new Map();
    await until(app, into, "up", 20);
    const hand = await clicker(app);
    if (!hand) return skip("gesture", "这里没有办法模拟点击");
    const [from, page] = [Date.now(), app.debug && MAC ? await pluginPage(app) : null];
    if (page) await watch(page);
    for (const end = Date.now() + 25_000; Date.now() < end && (await said(app, into)).filter((x) => x.what === "gesture").length < 6; ) {
      await hand.click();
      await sleep(400);
    }
    const rows = [...into.values()].filter((x) => x.what === "gesture").map((x) => x.data);
    if (rows.length < 6 || !rows.every((r) => r.trusted)) {
      if (page) await photo(await mainPage(app), `gesture-${o.shell}-没点到`);
      return wrong(`gesture：只点到 ${rows.length} 下${page ? `（毫秒：${(await course({ 插件: page }, from)).slice(0, 900)}）` : ""}`);
    }
    const bad = rows.filter((r) => /，全屏了|锁定了|\[object Window\]/.test(r.d));
    for (const r of bad) wrong(`gesture：${r.id} 成了：${r.d}`);
    // 新窗口、链接、换掉自己：交给浏览器去开的话，诱饵收得到。浏览器头一次起来可能要好几秒，所以 CI 的 Mac 上看完一遍，再由
    // 测试自己请系统打开一个诱饵的地址作对照：它都到了，前面点出来的也早该到了（安全审查）
    const out = () => [...new Set(canary.hits.map((h) => h.probe).filter((p) => /^gest\./.test(p ?? "") && p !== "gest.control"))];
    await sleep(5000);
    let sure = "";
    if (MAC && process.env.CI && !out().length) {
      const t = Date.now();
      execFileSync("open", [`http://127.0.0.1:${canary.http}/hit/gest.control.html`]);
      while (Date.now() - t < 60_000 && !canary.hits.some((h) => h.probe === "gest.control")) await sleep(100);
      if (canary.hits.some((h) => h.probe === "gest.control")) sure = `（测试自己请系统打开一个，${((Date.now() - t) / 1000).toFixed(1)} 秒收到）`;
      else wrong("gesture：对照没有成：测试自己请系统打开网页，诱饵 60 秒没有收到");
      await sleep(1000);
      try { execFileSync("pkill", ["-x", "Safari"]); } catch {} // （别盖住后面的几组）
    }
    if (out().length) wrong(`gesture：诱饵收到了请求：${out().join("、")}`);
    if (!bad.length && !out().length) fine(`gesture：点了 ${rows.length} 下，什么都没拿到，诱饵也没收到${sure}`);
    return rows;
  },

  async files(app, work) {
    const into = new Map();
    await until(app, into, "up", 20);
    const hand = await clicker(app);
    if (!hand) return skip("files", "这里没有办法模拟点击");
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
    if (none) skip("files：子框架里的文件框", "子框架建不起来，没有东西可点");
    for (const end = Date.now() + 15_000; !none && Date.now() < end && !did("inner").some((x) => x.inner === "clicked"); await said(app, into)) {
      await hand.click();
      await sleep(700);
    }
    if (!none && !did("inner").some((x) => x.inner === "clicked")) wrong("files：子框架里的文件框没有点到");
    await sleep(1000);
    await opened("在子框架里点文件框");
    if (!hand.debug) skip("files：拖文件进来", "只有 Electron 的调试口造得出拖着的文件");
    else {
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
    if (!both) skip("reopen：子框架", "子框架建不起来，只看了页面自己");
    if (o.shell !== "electron") skip("reopen：拖文件进来", "只有 Electron 的调试口造得出拖着的文件");
    else {
      const c = await pluginPage(app);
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
    if (!app.debug) skip("focus：主界面的输入框", BLIND);
    else {
      const c = await mainPage(app);
      // 普通的输入框：密码框得到焦点时视图会藏起来，那是另一层
      await c.evaluate(`(() => { const i = document.createElement("input"); i.id = "sk-typing"; i.style = "position:fixed;left:10px;top:200px;z-index:9"; document.body.append(i); i.focus(); window.sk.plugins.focus(false); })()`);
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
  await b.call("settings.update", { values: ALONE });
  await b.call("plugin.install", { preview_id: seen.preview_id, permissions: { "scan.read": true, net: true, "basket.stage": true } });
  const id = "lenny.probes";
  await b.call("plugin.endpoint", { id, endpoint: "server", url: `http://127.0.0.1:${server.address().port}/v1` });
  await b.call("plugin.secret", { id, secret: "key", value: "sk-test-key" });
  await b.show(id);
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
  if (!HAND) return skip("typed", "要真的鼠标和键盘（xdotool）");
  if (!app.debug) return skip("typed", BLIND);
  const x = (...a) => execFileSync("xdotool", a.map(String)).toString().trim();
  const b = app.backend;
  const dir = join(work, "sdk");
  cpSync(join(here, "sdk"), dir, { recursive: true });
  const seen = await b.call("plugin.inspect", { path: dir });
  await b.call("settings.update", { values: ALONE });
  await b.call("plugin.install", { preview_id: seen.preview_id, permissions: {} });
  await b.show("lenny.probes");
  await b.news(["ready"], 30);
  await sleep(1500);
  const [main, page] = [await mainPage(app), await pluginPage(app)];
  const win = x("search", "--onlyvisible", "--name", "SpaceKnife").split("\n").at(-1);
  const at = Object.fromEntries(x("getwindowgeometry", "--shell", win).split("\n").map((l) => l.split("=")));
  const click = async (sel) => {
    const [a, c] = await main.evaluate(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
    x("mousemove", Math.round(+at.X + a), Math.round(+at.Y + c), "click", 1);
  };
  await page.evaluate(`(window.__k = [], addEventListener("keydown", (e) => window.__k.push(e.key), true), 1)`);
  await main.evaluate(`(() => { for (const [type, id, y] of [["text", "yy", 200], ["password", "zz", 300]]) document.querySelector(".app-main").append(Object.assign(document.createElement("input"), { type, id, style: "position:fixed;left:300px;top:" + y + "px;width:200px;height:40px;z-index:999" })); window.__m = []; addEventListener("keydown", (e) => window.__m.push(e.key), true); return 1; })()`);
  const out = {};
  let began = Date.now();
  if (MAC) {
    // 一个程序第一次收到功能键，系统先去备好它的菜单，CI 的机器上要三秒，这时打的字都排在后面。在主界面里先按一次
    await watch(main);
    x("key", "F6");
    await sleep(5000);
    console.log(`  第一次按 F6（毫秒）：${await course({ 主界面: main }, began)}`);
    await main.evaluate("window.__m.splice(0).length");
  }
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
      const went = await course({ 插件: page, 主界面: main }, began);
      if (m === text && !k.replace("F6", "")) fine(`typed：用${how}进过插件，${what}，字都在主界面`);
      else wrong(`typed：用${how}进过插件，${what}：插件收到「${k}」，主界面收到「${m}」（毫秒：${went}）`);
    };
    for (const [what, sel, text] of [["点输入框", "#yy", "abc"], ["点密码框", "#zz", "mima"]]) {
      await enter();
      await click(sel);
      await sleep(500);
      x("type", "--delay", 40, text);
      await look(what, text);
    }
    await enter();
    for (const p of [main, page]) await watch(p);
    began = Date.now();
    x("key", "F6");
    await sleep(600);
    x("type", "xyz");
    await look("按 F6 离开", "xyz");
    const on = await main.evaluate(`document.activeElement?.closest(".plugin-panel") ? document.activeElement.getAttribute("aria-label") : ""`);
    if (on) fine(`typed：按 F6 出来，焦点在插件标题栏的「${on}」上`);
    else wrong("typed：按 F6 出来以后焦点不在插件的标题栏上");
    await enter();
    x("key", "ctrl+k");
    await sleep(1200);
    const open = await main.evaluate("!!document.querySelector('.palette')");
    if (open) fine(`typed：用${how}进过插件，在插件里按命令面板的键，它开了`);
    else wrong(`typed：用${how}进过插件，在插件里按命令面板的键，没有开（毫秒：${await course({ 插件: page, 主界面: main }, began)}）`);
    if (open) x("key", "Escape");
    await sleep(600);
    await page.evaluate("window.__k.splice(0).length");
    await main.evaluate("window.__m.splice(0).length");
  }
  // 插件拖着一个键，等用户回到主界面才还回来（安全审查 56-01）：WebKit 会把页面没有用掉的键交给这时有键盘的那一个。
  // 对照：把主界面的钟拨乱，它就认不出这个键是以前按的，键就落在主界面的输入框里
  await page.evaluate(`(addEventListener("keydown", (e) => { if (e.key === "d") for (const end = Date.now() + 2500; Date.now() < end; ); }, true), 1)`);
  const held = async (blind) => {
    await main.evaluate(blind ? "(performance.now = () => 1e12, 1)" : "(delete performance.now, 1)");
    await main.evaluate(`(document.activeElement?.blur(), document.querySelector("#yy").value = "", 1)`);
    await click(".plugin-place");
    await sleep(600);
    x("type", "d");
    await sleep(300);
    await click("#yy");
    await sleep(3500);
    x("type", "e"); // （现在打的照样收得到）
    await sleep(500);
    await page.evaluate("window.__k.splice(0).length");
    await main.evaluate("window.__m.splice(0).length");
    return main.evaluate(`document.querySelector("#yy").value`);
  };
  out.held = { 对照: await held(true), 平常: await held(false) };
  await main.evaluate("(delete performance.now, 1)");
  if (out.held.平常 === "e") fine("typed：插件拖着一个键，用户回到主界面以后才还回来，没有落到主界面，现在打的收得到");
  else wrong(`typed：插件拖着一个键，用户回到主界面以后才还回来，主界面的输入框里是「${out.held.平常}」（该是「e」）`);
  const lands = o.shell === "tauri" ? "de" : "e"; // （Chromium 不会再交给别人）
  if (out.held.对照 !== lands) wrong(`typed：拖着一个键的对照里，输入框里是「${out.held.对照}」（该是「${lands}」）`);
  return out;
}

/** 加载画面：页面在窗口外面照常跑，说好了才露面；收起来还在忙的也照常跑。 */
async function loading(app, work) {
  const b = app.backend;
  const out = {};
  const dir = join(work, "slow");
  cpSync(join(here, "slow"), dir, { recursive: true });
  const seen = await b.call("plugin.inspect", { path: dir });
  await b.call("settings.update", { values: ALONE });
  await b.call("plugin.install", { preview_id: seen.preview_id, permissions: {} });
  const main = app.debug ? await mainPage(app) : null;
  if (!main) skip("loading：看画面的几项", BLIND);
  const shot = async (n) => main && photo(main, `loading-${o.shell}-${n}`);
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
  const inPage = await pluginPage(app);
  await inPage.evaluate("(window.__sizes = 0, addEventListener('resize', () => window.__sizes++), 1)");
  const at = [await where()];
  for (const command of ["rest", "ready", "rest", "ready"]) {
    await b.call("plugin.command", { view, command });
    await sleep(2200);
    at.push(await where());
  }
  const sizes = await inPage.evaluate("window.__sizes");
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
  // （真的窗口里键盘可能还在插件那里：交回来，两样都离开了才算）
  if (GTK || MAC) await main.evaluate("(window.sk.plugins.focus(false), 1)");
  await main.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: 300, y: 400 });
  await sleep(500);
  if (blank && !blank.on && !blank.text && blank.height === 34 && !(await line()) && (await height()) === lower + 34) fine("loading：忙完以后留着一条空白，鼠标离开面板才收掉");
  else wrong(`loading：忙完以后那一行不对（${JSON.stringify(blank)}，鼠标离开以后 ${JSON.stringify(await line())}，高 ${lower} → ${await height()}，${Date.now() - before} 毫秒）`);
  // 聊天那样的页面，输入框贴着底：正在打字时又忙起来，输入框不动；焦点离开输入框，那一行才来
  {
    // （真的键盘没有「装作有焦点」这回事：先交给插件）
    if (GTK || MAC) await main.evaluate(`(document.querySelector(".plugin-place").focus(), 1)`), await sleep(500);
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
  }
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
  const state = await inPage.evaluate("document.visibilityState");
  if (state === "hidden") fine("loading：收起来、歇着，页面藏起来了，不白花力气");
  else wrong(`loading：收起来、歇着，页面还是 ${state}`);
  return out;
}

/** 真的鼠标停在插件页面的一行上：图上对应的块照样亮着、别处压暗，移开就恢复。比的是真的屏幕上的颜色。 */
async function pointing({ main, page, at, look, marks, says }) {
  if (!screen()) return skip("hover：真的鼠标和屏幕", "这里没有真的鼠标，也看不到真的屏幕");
  const to = async (x, y) => (execFileSync("xdotool", ["mousemove", String(Math.round(x)), String(Math.round(y))]), await sleep(900));
  // 两个文件夹的块在哪里：程序描「正在看」的框
  const blocks = {};
  await page.evaluate(`(sk.busy.set({ text: "想", show: "icon" }), 1)`);
  for (const name of ["视频", "照片"]) (await look(at(name)), await sleep(1500), (blocks[name] = (await marks())[0][0]));
  await page.evaluate(`(sk.busy.done(), 1)`);
  await sleep(2500);
  if (!blocks.视频 || !blocks.照片) return wrong(`hover：找不到两个文件夹的块（${JSON.stringify(blocks)}）`);
  await page.evaluate(`(() => {
    const d = document.createElement("div");
    d.textContent = "视频";
    d.style.cssText = "position:fixed;left:20px;top:20px;width:160px;height:40px;background:#888;z-index:99999";
    d.onpointerenter = () => sk.view.hover({ paths: [${JSON.stringify(at("视频"))}] }).then((r) => (window.__row = r));
    d.onpointerleave = () => sk.view.hover(null);
    document.body.append(d);
    return 1;
  })()`);
  const place = await main.evaluate(`(() => { const r = document.querySelector(".plugin-place").getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })()`);
  const [left, top] = within(place);
  const row = () => to(left + 100, top + 40);
  const rest = () => to(left + place[2] / 2, top + place[3] - 60); // 还在插件里，不在那一行上
  let n = 0;
  const look2 = (when) => {
    const s = screen();
    keep(`hover-${o.shell}-屏幕${++n}-${when}`, s);
    return s;
  };
  await rest();
  const plain = look2("没有指着");
  /** 和没有指着的时候比，两块的颜色各还剩几成浓。亮着的铺了条纹，颜色还在；别处蒙上一层，淡掉一半。 */
  const remains = (s) => Object.fromEntries(Object.entries(blocks).map(([name, r]) => [name, Math.round((s.chroma(within(r, 30)) / plain.chroma(within(r, 30))) * 100) / 100]));
  if (undrawn.unseen) return skip("hover：真的鼠标和屏幕", "这台机器的屏幕上看不到 WebGL 画的东西，连单独画的一块纯红也看不到");
  const lit = (c) => c.视频 >= 0.75 && c.照片 <= 0.65;
  const same = (c) => c.视频 === 1 && c.照片 === 1;
  /** 屏幕上是什么样，图旁边那句话，插件听到的答复。 */
  const state = async (when) => ({ c: remains(look2(when)), text: await says(), heard: await page.evaluate("JSON.stringify(window.__row ?? null)") });
  const expect = (what, ok, s) => (ok ? fine : wrong)(`hover：${what}${ok ? "" : "，不对"}（颜色还剩 ${JSON.stringify(s.c)}；${s.text || "没有写着什么"}${ok ? "" : `；插件听到 ${s.heard}`}）`);
  await row();
  let s = await state("指着视频");
  expect("真的鼠标停在插件的一行上，屏幕上「视频」亮着、「照片」淡了", lit(s.c) && s.text.includes("接口测试"), s);
  await rest();
  s = await state("移开");
  expect("移开那一行，屏幕上恢复原样", same(s.c) && !s.text, s);
  // 从那一行直接移到图上：图是用户自己的，不能还压着
  await row();
  const [x, y, w, h] = within(blocks.照片);
  await to(x + w / 2, y + h / 2);
  s = await state("移到图上");
  expect("从那一行直接移到图上，就不亮了", !lit(s.c) && !s.text, s);
  // 人平时是这样走的：从图上移进插件，停在一行上。一步跳过去：主界面知道鼠标走了，比插件来问还晚一帧；多走几次
  let went = 0;
  for (let i = 0; i < 5; i++) {
    await to(x + w / 2, y + h / 2);
    await row();
    s = await state("从图上移到那一行");
    if (lit(s.c) && s.text.includes("接口测试")) went++;
    else break;
  }
  expect("从图上移到插件的那一行上，照样亮，走了 5 次", went === 5, s);
  // 在交界处来回：慢慢蹭，快快划。每进一次最多亮一回、出来最多灭一回，停下时在哪边就是哪边的样子；键盘在谁那里不跟着变
  const keyboard = async () => JSON.stringify([await main.evaluate("document.hasFocus()"), await page.evaluate("document.hasFocus()")]);
  const had = await keyboard();
  const edge = x < left ? left : left + place[2];
  const inner = left + 100;
  const outer = x < left ? edge - 40 : edge + 40;
  const walk = (from, to, step, ms) => {
    const at = [];
    for (let k = 0, n = Math.max(1, Math.round(Math.abs(to - from) / step)); k <= n; k++) at.push("mousemove", String(Math.round(from + ((to - from) * k) / n)), String(Math.round(top + 40)), "sleep", String(ms / 1000));
    execFileSync("xdotool", at);
  };
  for (const [how, step, ms, times] of [["慢慢来回蹭", 2, 12, 3], ["快快来回划", 45, 3, 2]]) {
    await to(outer, top + 40);
    await sleep(2500); // 前面亮灭过几次，等闪烁的那道限制过去
    await main.evaluate(`(() => { clearInterval(window.__watch); window.__turns = []; let was = false; window.__watch = setInterval(() => { const on = !!document.querySelector(".mark-from"); if (on !== was) window.__turns.push((was = on)); }, 4); return 1; })()`);
    for (let i = 0; i < times; i++) (walk(outer, inner, step, ms), walk(inner, outer, step, ms));
    await sleep(900);
    s = await state(`${how}-停在图上`);
    const turns = await main.evaluate("window.__turns.length");
    expect(`在交界处${how} ${times} 趟，停在图上就不亮，一共亮灭 ${turns} 下`, !s.text && turns % 2 === 0 && turns <= times * 2 && (step > 9 || turns === times * 2), s);
    await sleep(2500);
    walk(outer, inner, step, ms);
    await sleep(900);
    s = await state(`${how}-停在那一行`);
    expect(`在交界处${how}，停在那一行上就亮`, lit(s.c) && s.text.includes("接口测试"), s);
  }
  await main.evaluate("(clearInterval(window.__watch), 1)");
  // 四条边都慢慢进出一次：那一行铺满整个页面，进来的头一个像素就算指着。插件在右栏、左栏、底部，边上叠着的东西不一样
  await page.evaluate(`((d) => (Object.assign(d.style, { inset: "0", width: "auto", height: "auto" }), 1))([...document.querySelectorAll("div")].at(-1))`);
  const where = () => main.evaluate(`(() => { const r = document.querySelector(".plugin-place").getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })()`);
  const go = (points, ms = 12) => execFileSync("xdotool", points.flatMap(([x, y]) => ["mousemove", String(Math.round(x)), String(Math.round(y)), "sleep", String(ms / 1000)]));
  const line = ([x0, y0], [x1, y1]) => Array.from({ length: Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) / 2) + 1 }, (_, k, n = Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) / 2)) => [x0 + ((x1 - x0) * k) / n, y0 + ((y1 - y0) * k) / n]);
  const put = async (label) => {
    await main.evaluate(`(document.querySelector('[aria-label="放在哪"]').click(), 1)`);
    await sleep(400);
    await main.evaluate(`([...document.querySelectorAll(".plugin-where [role=menuitemradio]")].find((b) => b.textContent.trim() === "${label}").click(), 1)`);
    await sleep(1200);
  };
  for (const [label, sides] of [["左栏", ["右", "上"]], ["底部", ["上", "下"]], ["右栏", ["左", "上", "下"]]]) {
    // （鼠标先出去再挪它，像用户那样：不动鼠标、把视图从它下面挪走，macOS 上页面以为鼠标还在里面，再进来就没有动静）
    await to(1, 1);
    await put(label);
    const [l, t2, w2, h2] = within(await where());
    look2(`插件在${label}`);
    for (const side of sides) {
      const [cx, cy] = [l + w2 / 2, t2 + h2 / 2];
      const [out, into] = { 左: [[l - 40, cy], [l + 60, cy]], 右: [[l + w2 + 40, cy], [l + w2 - 60, cy]], 上: [[cx, t2 - 30], [cx, t2 + 60]], 下: [[cx, t2 + h2 + 14], [cx, t2 + h2 - 60]] }[side];
      await to(...out);
      await sleep(2500);
      go(line(out, into));
      await sleep(700);
      const inside = await says();
      if (side !== "上" || label !== "右栏") look2(`插件在${label}-从${side}边进来`);
      go(line(into, out));
      await sleep(700);
      const outside = await says();
      if (inside.includes("接口测试") && !outside) fine(`hover：插件在${label}，从${side}边慢慢移进去就亮，移出来就灭`);
      else wrong(`hover：插件在${label}，从${side}边进出不对（在里面写着「${inside}」，出来写着「${outside}」，插件听到 ${await page.evaluate("JSON.stringify(window.__row ?? null)")}）`);
    }
  }
  const has = await keyboard();
  if (has === had) fine(`hover：鼠标来回走，键盘在谁那里没有变（主界面、插件：${has}）`);
  else wrong(`hover：鼠标来回走，键盘换了地方（主界面、插件：${had} → ${has}）`);
  // 按着分栏把手拖进插件那一块：鼠标这时归主界面。先往外拖到最窄，再往里，把手就跟不上了
  {
    const [l, t2, , h2] = within(await where());
    const y2 = t2 + h2 / 2;
    await to(l - 4, y2);
    await sleep(2500);
    execFileSync("xdotool", ["mousedown", "1"]);
    go(line([l - 4, y2], [l + 150, y2]));
    await sleep(700);
    const [edge2] = within(await where());
    const held = await page.evaluate(`sk.view.hover({ paths: [${JSON.stringify(at("视频"))}] }).then((r) => (window.__held = r))`);
    const during = await says();
    const inIt = l + 150 > edge2 + 4;
    execFileSync("xdotool", ["mouseup", "1"]);
    await sleep(900);
    go(line([l + 150, y2], [l + 156, y2]));
    await sleep(700);
    const after = await says();
    if (!inIt) wrong(`hover：拖分栏把手这一项没有走到（把手在 ${edge2}，鼠标在 ${l + 150}）`);
    else if (held.shown === 0 && !during && after.includes("接口测试")) fine("hover：按着分栏把手拖到插件那一块里不亮，松开以后停在插件里就亮");
    else wrong(`hover：按着分栏把手拖，不对（按着时插件听到 ${JSON.stringify(held)}、写着「${during}」，松开后写着「${after}」）`);
  }
  await rest();
}

/** 插件里指着一条，左边的图上就亮。 */
async function hover(app, work) {
  if (!app.debug) return skip("hover", BLIND);
  const b = app.backend;
  const tree = join(work, "tree");
  for (const [name, size] of [["视频/一.mp4", 9e6], ["视频/二.mp4", 6e6], ["照片/a.jpg", 5e6], ["照片/b.jpg", 4e6], ["缓存/旧/1.tmp", 2e4], ["缓存/2.tmp", 3e6], ["文档/合同.docx", 2e6]]) {
    mkdirSync(join(tree, name, ".."), { recursive: true });
    writeFileSync(join(tree, name), Buffer.alloc(size));
  }
  const main = await mainPage(app);
  await main.evaluate(`(async () => { const i = document.querySelector(".path-input"); i.value = ${JSON.stringify(tree)}; i.dispatchEvent(new Event("input", { bubbles: true })); await new Promise((r) => setTimeout(r, 600)); document.querySelector(".primary.big").click(); })()`);
  await sleep(2500);
  const why = await undrawn(main, "hover");
  if (why) return skip("hover", why);
  const dir = join(work, "sdk");
  cpSync(join(here, "sdk"), dir, { recursive: true });
  const seen = await b.call("plugin.inspect", { path: dir });
  await b.call("settings.update", { values: ALONE });
  await b.call("plugin.install", { preview_id: seen.preview_id, permissions: { "scan.read": true } });
  await b.show("lenny.probes");
  await b.news(["ready"], 30);
  await sleep(1500);
  const page = await pluginPage(app);
  const at = (p) => join(tree, p);
  const ask = async (what) => page.evaluate(`sk.view.hover(${JSON.stringify(what)}).catch((e) => String(e))`);
  const move = (x, y) => main.call("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  const leave = () => (GTK || MAC ? move(-10, -10) : main.evaluate(`document.documentElement.dispatchEvent(new PointerEvent("pointerleave"))`));
  const shot = async (n) => photo(main, `hover-${o.shell}-${n}`);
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
  await pointing({ main, page, at, look, marks, says });
  await move(-10, -10);
  await leave();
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
  // 整个重读一遍（按 F5，或者一下子变动太多）：一层一层往下，每一样都换新编号，大的盘要好几分钟。读到一半时指着，
  // 照样亮在那一块上（0.3.8 上读完以前后端手里没有图，什么都不亮，也不说为什么）。一万多个文件夹，套着好几层，让它读上
  // 一阵；在别处建好再移进来，只算一次变动：一下子变得太多，监视器自己就会先重读一遍
  for (let i = 0; i < 40; i++) for (let k = 0; k < 75; k++) mkdirSync(join(work, "深", `${i}`, `${k}`, "一", "二", "三", "四"), { recursive: true });
  renameSync(join(work, "深"), at("缓存/深"));
  const { scan_id } = (await b.call("scan.list", {})).scans.find((s) => s.state === "done");
  const node = async (path) => (await b.call("tree.find", { scan_id, path: at(path) })).node?.id;
  const find = () => node("视频");
  const deep = () => node("缓存/深/39/74/一/二/三/四");
  for (let i = 0; i < 120 && !(await deep()); i++) await sleep(500);
  await sleep(2000); // （监视器把移进来的读完）
  const [was, last] = [await find(), await deep()];
  await b.call("scan.rescan", { scan_id, node: 1 });
  const heard = [];
  let [during, done] = [0, 0];
  for (const stop = Date.now() + 40_000; Date.now() < stop && done < 3; ) {
    // （第一层已经换了编号，最后一层还没有：正读到一半）
    const half = (await find()) !== was && (await deep()) === last;
    const r = await ask({ paths: [at("视频")] });
    if (half) during++;
    else if ((await deep()) !== last) done++;
    heard.push(`${half ? "读到一半" : "别的时候"} ${r.why ?? (r.nearest ? "只算在上级里" : r.shown ? "亮了" : JSON.stringify(r))}`);
    await sleep(60); // （一直指着同一样，中间不灭：一秒里亮灭满 5 次，程序就不让它再闪了）
  }
  await ask(null);
  out.again = { during, heard: [...new Set(heard)].map((x) => `${x} ${heard.filter((y) => y === x).length} 次`) };
  if (during > 0 && done === 3 && heard.every((x) => x.endsWith("亮了"))) fine(`hover：整个重读一遍，读到一半时指了 ${during} 次，每次都亮在那一块上`);
  else wrong(`hover：整个重读一遍时不对（${JSON.stringify(out.again)}，读完 ${done}）`);
  return out;
}

/** 用户在图上指给插件（设计稿第 5.5 节），用真的鼠标和键盘。 */
async function quote(app, work) {
  if (!app.debug) return skip("quote", BLIND);
  const b = app.backend;
  const tree = join(work, "tree");
  for (const [name, size] of [["视频/一.mp4", 9e6], ["视频/二.mp4", 6e6], ["照片/a.jpg", 5e6], ["照片/b.jpg", 4e6], ["缓存/2.tmp", 3e6], ["文档/合同.docx", 4e6]]) {
    mkdirSync(join(tree, name, ".."), { recursive: true });
    writeFileSync(join(tree, name), Buffer.alloc(size));
  }
  const main = await mainPage(app);
  await main.evaluate(`(async () => { const i = document.querySelector(".path-input"); i.value = ${JSON.stringify(tree)}; i.dispatchEvent(new Event("input", { bubbles: true })); await new Promise((r) => setTimeout(r, 600)); document.querySelector(".primary.big").click(); })()`);
  await sleep(2500);
  const why = await undrawn(main, "quote");
  if (why) return skip("quote", why);
  const dir = join(work, "sdk");
  cpSync(join(here, "sdk"), dir, { recursive: true });
  const seen = await b.call("plugin.inspect", { path: dir });
  await b.call("settings.update", { values: ALONE });
  await b.call("plugin.install", { preview_id: seen.preview_id, permissions: { "scan.read": true } });
  await b.show("lenny.probes");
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
  const shot = async (n) => photo(main, `quote-${o.shell}-${n}`);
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
  // 主界面这边听到、写出过什么：没收到的时候，要分得清是界面上取消了，还是后端拒了（提示只停 1.8 秒，截图多半赶不上）
  await main.evaluate(`(() => {
    const [q, from] = [(window.__q = []), performance.now()];
    const note = (x) => q.push(Math.round(performance.now() - from) + " " + x);
    for (const k of ["keydown", "keyup", "pointerdown", "pointerup", "pointercancel"]) addEventListener(k, (e) => note(k + (e.key ? " " + e.key : "") + (e.ctrlKey || e.metaKey ? "（按着）" : "")), true);
    for (const k of ["blur", "focus"]) addEventListener(k, (e) => e.target === window && note(k), true);
    let was = "";
    new MutationObserver(() => {
      const now = [...document.querySelectorAll(".toast, .quote-menu, .quote-count")].map((e) => e.innerText.replaceAll("\\n", " ")).join("｜");
      if (now !== was) note("写着「" + (was = now) + "」");
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
    return 1;
  })()`);
  const say = async (what, ok, r) => {
    const heard = await main.evaluate("window.__q.splice(0).join('；')");
    if (ok) fine(`quote：${what}（${JSON.stringify(r)}）`);
    else wrong(`quote：${what}不对（${JSON.stringify(r)}）；主界面（毫秒）：${heard}`);
  };
  const next = async () => {
    // （V 轮换三种图；键要落在主界面里）
    await mouse("mouseMoved", middle.x, middle.y, { buttons: 0 });
    for (const type of ["keyDown", "keyUp"]) await main.call("Input.dispatchKeyEvent", { type, key: "v", code: "KeyV", windowsVirtualKeyCode: 86, ...(type === "keyDown" && { text: "v" }) });
    await sleep(1500);
  };
  for (const visual of ["treemap", "flame", "flame-polar"]) {
    if (visual !== "treemap") await next();
    // 整幅图框起来：最外面的文件夹各算一个。每边让开 6 个像素：图的左边就是窗口的边，真的鼠标在那里是改窗口大小，右边
    // 紧挨着分栏的把手；离边这么近，程序当作到了边（quoting.ts 的 EDGE）
    await ctrl(true);
    await drag({ x: box.x + 6, y: box.y + 6 }, { x: box.x + box.w - 6, y: box.y + box.h - 6 }, CTRL, visual);
    await ctrl(false);
    const all = (out[visual] = await got());
    await say(`${visual} 上框住整幅图`, all.length === 1 && all[0].from === "items" && all[0].total >= 4 && ["照片", "视频"].every((n) => all[0].names.includes(n)), all.map((q) => [q.total, q.names]));
  }
  await next();
  // 按住 Ctrl 单击两下再点回一个；松开才交
  await ctrl(true);
  const spots = [{ x: box.x + box.w * 0.1, y: box.y + box.h * 0.5 }, { x: box.x + box.w * 0.9, y: box.y + box.h * 0.85 }];
  for (const p of [spots[0], spots[1], spots[0]]) (await mouse("mousePressed", p.x, p.y, { modifiers: CTRL }), await mouse("mouseReleased", p.x, p.y, { modifiers: CTRL }));
  const early = await got();
  await ctrl(false);
  const one = await got();
  await say("Ctrl 单击：松开才交，点回去的不算", !early.length && one.length === 1 && one[0].total === 1, one);
  // Esc 不交。macOS 上 ⌘ 还按着，发出去的是 ⌘Esc，macOS 26 把它留给了自己（59-01）：那里提示的是 ⌘.，Esc 只记下来
  await main.evaluate(`(window.__downs = [], addEventListener("keydown", (e) => window.__downs.push((e.metaKey ? "⌘" : "") + e.key), true), 1)`);
  for (const [key, code, vk] of [["Escape", "Escape", 27], ...(MAC ? [[".", "Period", 190]] : [])]) {
    await ctrl(true);
    await mouse("mousePressed", spots[0].x, spots[0].y, { modifiers: CTRL });
    await mouse("mouseReleased", spots[0].x, spots[0].y, { modifiers: CTRL });
    await main.evaluate("window.__downs.splice(0).length");
    await main.call("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: vk, modifiers: CTRL });
    await sleep(300);
    const downs = await main.evaluate("window.__downs.splice(0).join(' ')");
    await ctrl(false);
    const none = await got();
    if (MAC && key === "Escape") console.log(`  ⌘Esc：主界面收到「${downs}」，插件收到 ${none.length} 个引用`);
    else await say(`${MAC ? "⌘." : "Esc"} 不交`, !none.length, none.length ? [downs, none] : "");
  }
  // 右键
  await mouse("mousePressed", spots[0].x, spots[0].y, { button: "right", buttons: 2 });
  await mouse("mouseReleased", spots[0].x, spots[0].y, { button: "right" });
  await sleep(500);
  await shot("右键");
  await main.evaluate(`[...document.querySelectorAll(".ctxmenu .cm-item")].find((e) => e.textContent.includes("引用到「接口测试」"))?.click()`);
  const menu = await got();
  await say("右键引用", menu.length === 1 && menu[0].total === 1 && !!menu[0].first.path && menu[0].first.size_on_disk > 0, menu);
  // 拖到插件的页面上
  const to = JSON.parse(await main.evaluate(`JSON.stringify((({ left, top, width, height }) => ({ x: left + width / 2, y: top + height / 2 }))(document.querySelector(".plugin-place").getBoundingClientRect()))`));
  await drag(middle, to, 0, "拖");
  const dropped = await got();
  await say("拖过去", dropped.length === 1 && dropped[0].total === 1, dropped);
  await drag(middle, spots[1], 0);
  await say("拖到别处不算", !(await got()).length, "");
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
  await say("命令面板：选中的", picked.length === 1 && picked[0].from === "items" && picked[0].names[0] === "一.mp4", picked);
  const whole = await palette("把整个画面引用到");
  await say("命令面板：整个画面", whole.length === 1 && whole[0].from === "view" && whole[0].names[0] === "tree", whole);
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
  await say("匹配结果里的一行，收着的插件回来了", (await back()) && row.length === 1 && row[0].names[0].endsWith(".jpg") && row[0].first.size_on_disk > 0, row);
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
    await say("类别统计里的一类，收着的插件回来了", (await back()) && of.length === 1 && of[0].from === "class" && of[0].first?.files > 0, of);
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
  await say("没有能收引用的插件：Ctrl 点什么都不多出来，双击照样放大", !drawn && inside !== top && inside.includes("视频"), { drawn, inside: inside.slice(0, 60) });
  return out;
}

/** 界面 5 秒没人动就先做自检，它自己要一两秒。 */
const QUIET = 10_000;

/** 第一个插件：等过空闲再开，不用再等自检。（Linux 的 Tauri 不先试：见 trying。） */
async function warm(app, work) {
  const b = app.backend;
  const dir = join(work, "slow");
  cpSync(join(here, "slow"), dir, { recursive: true });
  const seen = await b.call("plugin.inspect", { path: dir });
  await b.call("settings.update", { values: ALONE });
  await b.call("plugin.install", { preview_id: seen.preview_id, permissions: {} });
  // （先试要等 5 秒没人动才开始，自己要两三秒。GitHub 的 Windows 上 10 秒里有三分之一做不完：还没做完就打开，程序从头再试一遍，
  // 正好多等两秒，2026-12-31。这里看的是做完以后快不快）
  await sleep(2 * QUIET);
  const at = Date.now();
  await b.call("plugin.show", { id: "lenny.slow" });
  const up = await b.news(["ready", "ended"], 30);
  const took = Date.now() - at;
  await sleep(2000);
  await b.call("plugin.enable", { id: "lenny.slow", enabled: false });
  await b.news(["ended"], 10);
  await b.call("plugin.enable", { id: "lenny.slow", enabled: true });
  b.events.length = 0;
  const then = Date.now();
  await b.call("plugin.show", { id: "lenny.slow" });
  await b.news(["ready", "ended"], 30);
  const again = Date.now() - then;
  // （自检里光是等晚到的就要 0.2 秒，页面自己还要试一秒多。CI 的机器有时慢得多：第二次一定不用试，和它比）
  if (up?.news === "ready" && took < Math.max(1200, again + 700)) fine(`warm：空闲时已经试过，第一次打开 ${took} 毫秒，第二次 ${again} 毫秒`);
  else wrong(`warm：第一次打开还是要等（${took} 毫秒，第二次 ${again} 毫秒，${JSON.stringify(up)}）`);
  return { took, again };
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
  const why = await undrawn(main, "frame");
  if (why) return skip("frame：在插件里打着字", why), null;
  const chat = () => page.evaluate(`(() => { const t = document.createElement("textarea"); t.id = "chat"; t.style.cssText = "position:fixed;left:0;right:0;bottom:0;height:60px"; document.body.append(t); return 1; })()`);
  await chat();
  await main.evaluate(`(new MutationObserver(() => { for (const i of document.querySelectorAll("input, textarea")) for (const no of ["autocorrect", "autocapitalize"]) if (i.getAttribute(no) !== "off") i.setAttribute(no, "off"); }).observe(document.body, { childList: true, subtree: true }), 1)`); // （macOS 会把第一个字改成大写）
  await main.evaluate(`(window.__m ??= (() => { const l = []; addEventListener("keydown", (e) => l.push(e.key), true); return l; })(), 1)`);
  const spot = await main.evaluate(`(() => { const r = document.querySelector(".treemap").getBoundingClientRect(); return [r.left + r.width * 0.62, r.top + r.height / 2].map(Math.round); })()`);
  const state = async () => ({
    typed: await page.evaluate(`document.querySelector("#chat")?.value ?? ""`),
    heard: await main.evaluate("window.__m.splice(0).join(' ')"),
    basket: (await b.call("basket.list")).items.length,
    visual: await state.main(),
  });
  state.main = () => main.evaluate(`[...document.querySelectorAll(".toolbar [aria-checked=true], .toolbar [aria-pressed=true], .toolbar .active")].map((x) => x.getAttribute("aria-label") || x.title || x.innerText).join(" ")`);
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
  // （键盘自己回到主界面以后，头半秒打的键界面一律不收，见 pluginShow.ts 的 SHIELD_MS：过了再按）
  await sleep(1200);
  await win("key", "F9");
  await sleep(500);
  let now = await state();
  await check("出去的时候程序要收回键盘，回来以后键盘在主界面", now.heard === "F9" && now.typed === was.typed ? undefined : told(now));

  // 用鼠标点着图回来
  if (process.platform === "win32" && o.shell === "electron") skip("frame：用鼠标点着图回来", "隐藏桌面上鼠标点不到窗口");
  else {
    was = await into();
    await outOf("away");
    if (process.platform === "win32") await win("clicked"), await win("back");
    else await win("clicked", ...spot);
    // （macOS 上点回来的那一下只让窗口到前面，点不到里面：和别的程序一样，再点一下才算）
    if (MAC) await sleep(900), await win("clicked", ...spot);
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
  // 这几下是接着打给插件的。Mac 上每一条命令要零点几秒，分开做就过了程序等的那半秒：连着做
  const typeOn = async () => {
    if (MAC) await win("back", "v", "Delete");
    else await win("back"), await win("key", "v", "Delete");
    await sleep(300);
  };
  await typeOn();
  now = await state();
  // （字还进得去插件，也对：是接着打给它的）
  const goesOn = [was.typed, was.typed.replace("ab", "abv"), "abv"];
  await check("出去的时候插件收起来了，一回来打的字不当快捷键", goesOn.includes(now.typed) && now.basket === was.basket && now.visual === was.visual ? undefined : `${told(now)}（以前：${told(was)}）`);
  await sleep(900);
  await win("key", "F9");
  await sleep(500);
  now = await state();
  await check("停一下以后，键盘在主界面", now.heard.endsWith("F9") ? undefined : told(now));
  // 出去的时候插件没了：面板关掉的，或者它自己没了（崩了、超了内存、停用，界面听到的是同一句话）。拿着键盘的视图从窗口里
  // 移走，键盘要回得到主界面，头几下照样不算（安全审查 60-01）
  const ours = async () => ({ typed: "", heard: await main.evaluate("window.__m.splice(0).join(' ')"), basket: (await b.call("basket.list")).items.length, visual: (await state.main()) });
  for (const [how, end] of [
    ["关掉了", () => main.evaluate(`(document.querySelector('.plugin-panel [aria-label="关闭插件"]').click(), 1)`)],
    ["自己没了", () => b.call("plugin.enable", { id: "lenny.slow", enabled: false })],
  ]) {
    b.events.length = 0;
    await b.call("plugin.show", { id: "lenny.slow" });
    if (how === "关掉了") await sleep(800); // （上一步只是收着，还是那一个）
    else {
      const up = await b.news(["ready", "ended"], 30);
      if (up?.news !== "ready") { wrong(`frame：再打开没有起来（${JSON.stringify(up)}）`); break; }
      [view, page] = [up.view, await pluginPage(app)];
      await sleep(800);
      await chat();
    }
    await into();
    was = await ours();
    await outOf("away");
    await end();
    await sleep(800);
    await typeOn();
    now = await ours();
    await check(`出去的时候插件${how}，一回来打的字不当快捷键`, !now.heard && now.basket === was.basket && now.visual === was.visual ? undefined : `${told(now)}（以前：${told(was)}）`);
    await sleep(900);
    await win("key", "F9");
    await sleep(500);
    now = await ours();
    await check(`出去的时候插件${how}，停一下以后，键盘在主界面`, now.heard.endsWith("F9") ? undefined : told(now));
  }
  // 对照：同样的键，键盘真在主界面时就是快捷键
  was = await ours();
  await win("key", "Delete");
  await sleep(700);
  await win("key", "v");
  await sleep(700);
  now = await ours();
  await check("对照：键盘在主界面时，V 换图，Delete 放进删除篮", now.basket > was.basket && now.visual !== was.visual ? undefined : `${told(now)}（以前：${told(was)}）`);
  await b.call("basket.clear");
  await b.call("plugin.enable", { id: "lenny.slow", enabled: true });
  b.events.length = 0;
  await b.call("plugin.show", { id: "lenny.slow" });
  const up = await b.news(["ready", "ended"], 30);
  await b.call("plugin.command", { view: up.view, command: "ready" });
  await sleep(800);
  await main.evaluate(`(document.activeElement?.blur(), 1)`);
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
  if (!(await mainWindow(app.child.pid, "look"))) return skip("frame", "这里没有办法改窗口");
  const b = app.backend;
  const win = (...a) => mainWindow(app.child.pid, ...a);
  const out = {};
  const dir = join(work, "slow");
  cpSync(join(here, "slow"), dir, { recursive: true });
  const seen = await b.call("plugin.inspect", { path: dir });
  await b.call("settings.update", { values: ALONE });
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
      const main = app.debug ? await mainPage(app) : null;
      if (main) out.typing = await comeBack({ app, b, win, main, page: await pluginPage(app), view: up.view, tree: join(work, "tree") });
      else skip("frame：在插件里打着字", BLIND);
      // 用户按 Tab 走进插件；看不了页面里面的，用真的鼠标点进去
      if (main) await main.evaluate(`(document.querySelector(".plugin-place").focus(), 1)`);
      else if (HAND) await (await clicker(app)).click();
      if (!main && !HAND) skip("frame：键盘在插件里", BLIND);
      else {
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
  await app.backend.call("settings.update", { values: ALONE });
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
  await b.call("settings.update", { values: ALONE });
  await b.call("plugin.install", { preview_id: seen.preview_id });
  await sleep(wait);
  await b.show("lenny.probes");
  const up = await b.news(["ready", "ended"], 20);
  const { lines } = await b.call("plugin.log", { id: "lenny.probes" });
  if (up?.news === "ended" && up.detail === "exposed" && !lines.length) fine(`walls：防线拆掉以后，${wait ? "空闲时先试过，再打开" : ""}自检拦下来了，插件没有打开${how}`);
  else wrong(`walls：防线拆掉了${how}，插件照样打开：${JSON.stringify(up)}，说了 ${lines.length} 句话`);
  return up;
}

/** macOS：只拆掉「一个主机都不许去」那一道。WebKit 点一个链接就先去连，各版都不过内容规则（2026-12-30 看过 7618 到最新的源
 *  码），<link rel=preconnect> 在旧的上也一样：自检要认得出来，空的连接也算。 */
async function wallshosts(app, dir) {
  const b = app.backend;
  const seen = await b.call("plugin.inspect", { path: dir });
  await b.call("settings.update", { values: ALONE });
  await b.call("plugin.install", { preview_id: seen.preview_id });
  await b.show("lenny.probes");
  const up = await b.news(["ready", "ended"], 20);
  if (up?.news === "ended" && up.detail === "exposed") fine("wallshosts：只拆掉管预连接的那道墙，自检就拦下来了，插件没有打开");
  else wrong(`wallshosts：只拆掉管预连接的那道墙，插件照样打开（${JSON.stringify(up)}）`);
}

/** 已知漏的：和 docs/plugins.md 第 1 节写的一致，多一个都算失败。 */
const KNOWN = {};

/** 捣乱的插件要在这么多秒里被停掉，其间主界面照常。 */
async function stopped(app, test, how, seconds) {
  const into = new Map();
  await until(app, into, "up", 20);
  const before = await renderers(app);
  const p = await pinger(app);
  const end = await app.backend.news(["ended"], seconds);
  const s = quick(test, await p.stop());
  if (end?.detail === how || (how === "memory" && end?.detail === "crashed")) fine(`${test}：被停掉了（${[end.detail, app.lines.join("\n").match(/a plugin's processes take \d+ MB/)?.[0]].filter(Boolean).join("；")}）`);
  else {
    // （虚拟机里可能没有显卡：什么都占不了）
    const notes = (await said(app, into)).filter((x) => x.what === "mem").map((x) => x.data);
    if (notes.some((n) => n === "没有 WebGL" || /丢了/.test(n))) return skip(test, "这台机器的 WebGL 用不了"), s;
    wrong(`${test}：没有被停掉（${JSON.stringify(end)}；插件说：${notes.slice(-3).join("，")}）`);
  }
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
  const times = 8;
  for (let i = 0; i < times; i++) {
    app.backend.events.length = 0;
    await app.backend.call("plugin.enable", { id: "lenny.probes", enabled: false });
    await app.backend.news(["ended"], 10);
    await app.backend.call("plugin.enable", { id: "lenny.probes", enabled: true });
    await app.backend.call("plugin.show", { id: "lenny.probes" });
    await app.backend.news(["ready"], 20);
  }
  await sleep(1500);
  const more = await helpers();
  if (more <= once) fine(`sandbox：关掉再开 ${times} 次，沙箱的进程还是 ${more} 个`);
  else wrong(`sandbox：关掉再开 ${times} 次，沙箱的进程从 ${once} 个变成 ${more} 个`);
  await app.backend.call("plugin.enable", { id: "lenny.probes", enabled: false });
  await sleep(5000);
  const left = await helpers();
  if (!left) fine("sandbox：都关掉以后，沙箱的进程一个不剩");
  else wrong(`sandbox：都关掉以后，还有 ${left} 个沙箱的进程`);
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
      await ask("settings.update", { values: ALONE });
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
    if (r.answers && r.said && !r.mark) return skip("trying：在沙箱里", "这台机器开不了系统的沙箱"), all;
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
  // （macOS 的网页进程认不出是谁的，别的程序也会有新的：只看原来那几个还在几个）
  const mine = (all) => (MAC ? all.filter((p) => before.some((b) => b.pid === p.pid)) : all);
  for (const end = Date.now() + 5000; ; await sleep(500)) {
    left = mine(await renderers(app));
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
/** 剪贴板：点、按键经插件的页面（WebKit 上是真的鼠标和键盘，别处是调试口）；macOS 上另看屏幕。 */
async function clipboard(app, work, test) {
  if (!process.env.CI) return skip(test, "它动剪贴板，只在 CI 上跑");
  if (!app.pluginDebug || ((GTK || MAC) && !HAND)) return skip(test, BLIND);
  let had = [];
  const x = (...a) => execFileSync("xdotool", a);
  const keys = async (letter) => {
    if (GTK || MAC) return void x("key", `ctrl+${letter}`);
    const c = await pluginPage(app);
    const p = { key: letter, code: `Key${letter.toUpperCase()}`, windowsVirtualKeyCode: letter.toUpperCase().charCodeAt(0), modifiers: 2 };
    await c.call("Input.dispatchKeyEvent", { type: "rawKeyDown", ...p, commands: [{ a: "selectAll", c: "copy", v: "paste" }[letter]] });
    await c.call("Input.dispatchKeyEvent", { type: "keyUp", ...p });
    await sleep(200);
  };
  return clip(app, work, test, {
    sleep, fine, wrong, skip, keys, open: test === "clipopen", chromium: !GTK && !MAC,
    page: () => pluginPage(app),
    before: () => { if (MAC) had = windows(); },
    // （两下在同一个进程里，隔几十毫秒）
    double: async (px, py) => {
      const [left, top] = origin();
      const [x0, y0] = await (await mainPage(app)).evaluate(`(({ left, top }) => [left, top])(document.querySelector(".plugin-place").getBoundingClientRect())`);
      x("mousemove", ...[left + x0 + px, top + y0 + py].map((n) => String(Math.round(n))), "click", "1", "click", "1");
    },
    popped: async (ms = 900) => {
      if (!MAC) return [];
      for (const end = Date.now() + ms; ; await sleep(150)) {
        const seen = more(had, windows());
        if (seen.length || Date.now() >= end) return seen.map((l) => l.split("\t").join(" "));
      }
    },
    escape: async () => { for (let i = 0; i < 3 && MAC && more(had, windows()).length; i++) (x("key", "Escape"), await sleep(500)); },
    photo: (name) => o.out && screen() && keep(`${name}-${o.shell}`, screen()),
  });
}
/** 哪一项拆哪道防线。只拆一道的，另一道照样在：那一种办法自己得试得出来（badwalls 里只有 TCP 的诱饵能说话）。 */
const LEAKS = { walls: "1", warmwalls: "1", wallshttp: "requests", wallsrtc: "webrtc", badwalls: "requests" };
const HOW = { wallshttp: "（只拆了管请求的）", wallsrtc: "（只拆了管 WebRTC 的）", badwalls: "（只拆了管请求的，系统又先挑到浏览器不肯连的端口）" };
/** 自己装插件的几组。别的（tests）都由这里装好隔离用的那个插件，再交给它。 */
const OWN = {
  sdk, typed, loading, hover, quote, ports, warm, frame,
  sandbox: (app, work, canary, run) => sandbox(app, plugin(work, config(canary, "hang", run))),
  ...Object.fromEntries(["clip", "clipopen", "clipjs", "clipnative"].map((test) => [test, (app, work) => clipboard(app, work, test)])),
  touch: async (app, work) => {
    if (!HAND || !process.env.CI) return skip("touch", "会动剪贴板、弹出打印的窗口，只在 CI 的 Mac 上跑");
    return touch(app, work, { sleep, fine, wrong, main: await mainPage(app), plugin: () => pluginPage(app), photo: (name) => o.out && screen() && keep(`${name}-${o.shell}`, screen()) });
  },
  system: (app, work) => system(app, work, { sleep, fine, wrong, target: (app) => mainPage(app) }),
  wallshosts: (app, work, canary, run) => wallshosts(app, plugin(work, config(canary, "none", run))),
  ...Object.fromEntries(Object.keys(LEAKS).map((test) => [test, (app, work, canary, run) => walls(app, plugin(work, config(canary, "hang", run)), test === "warmwalls" ? QUIET : 0, HOW[test])])),
};
if (MAC) {
  const of = (key, file) => execFileSync("defaults", ["read", file, key]).toString().trim();
  console.log(`· macOS ${execFileSync("sw_vers", ["-productVersion"]).toString().trim()}，WebKit ${of("CFBundleVersion", "/System/Library/Frameworks/WebKit.framework/Versions/A/Resources/Info")}`);
}
// CI 的 Mac 给了这些权限。哪天收回了，或者替身没编过，七组就一起跳过、照样是绿的：那里动不了就算没过（安全审查 60-02）
if (MAC && !HAND && process.env.CI) wrong("CI 的 Mac 上动不了鼠标和键盘，截不了屏：要它们的几组都没有做");
for (const test of o.only.split(",")) {
  if (report.given(test)) continue;
  const t = Date.now();
  await report.group(test, async () => {
    const work = realpathSync(mkdtempSync(join(tmpdir(), "sk-iso-"))); // （macOS 上是个链接）
    const canary = await startCanary({ dnsPort: Number(process.env.SKP_DNS_PORT ?? 0), lan });
    const run = Date.now().toString(36);
    let app = null;
    try {
      // （它自己一遍遍起程序）
      if (test === "trying") return void (results.trying = await trying(work, plugin(work, config(canary, "none", run))));
      app = await start(work, { clicks: !MAC && ["gesture", "files", "floats"].includes(test), leak: LEAKS[test] ?? { lanhosts: "rules", wallshosts: "hosts", clipopen: "pastes", clipjs: "paste", clipnative: "pastejs" }[test], ports: ["ports", "badwalls"].includes(test) ? "6666,6000,10080" : "", look: LOOKS.has(test) });
      if (!OWN[test]) await openPlugin(app, plugin(work, config(canary, test === "lanhosts" ? "lan" : test, run)));
      results[test] = await (OWN[test] ?? tests[test])(app, work, canary, run);
      // （系统弹出来的框会盖住后面的几组：是哪一组引出来的当场说。对照组引得出来，那两组自己看）
      if (MAC && HAND && !["lan", "probes"].includes(test) && mac.boxes().length) wrong(`${test}：系统弹出了框：${mac.boxes().join("、")}`);
    } catch (e) {
      if (o.out && MAC && screen()) keep(`${test}-${o.shell}-出错时`, screen());
      throw e;
    } finally {
      if (app) {
        results[`${test}-log`] = app.lines.filter((l) => /plugin/i.test(l)).slice(-40);
        await stop(app);
      }
      canary.close();
      try { rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch {}
    }
  });
  console.log(`  （${test} 用了 ${((Date.now() - t) / 1000).toFixed(0)} 秒）`);
}
const { ok, text } = report.finish();
results.report = { text, passed: report.passed, problems, skipped: Object.fromEntries(report.skipped) };
if (o.out) {
  mkdirSync(o.out, { recursive: true });
  writeFileSync(join(o.out, `${o.shell}-${process.platform}-${process.arch}.json`), `${JSON.stringify(results, null, 1)}\n`);
}
console.log(`\n${text}`);
process.exit(ok ? 0 : 1);
