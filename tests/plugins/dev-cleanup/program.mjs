// 起一份真的 SpaceKnife（Electron 或 Tauri 外壳），像用户那样操作它的窗口和插件的面板。
// 窗口经浏览器的远程调试口操作。Windows 本机要在隐藏桌面里跑（packaging/hidden-desktop.ps1）。Tauri 在 Linux 上走 WebKit
// 的检查器（程序是 ../isolation/inspectable.mjs 编的那份），在 macOS 上走测试用的程序自己的口子（带 probe 特性的那份）。

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { targets, WebKit } from "../ai-chat/webkit.mjs";
import { forget, MacPage } from "../isolation/mac.mjs";

const ROOT = resolve(import.meta.dirname, "../../..");
const SHELL_DIR = join(ROOT, "apps", "electron-shell");
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function until(f, what, seconds = 15) {
  let last;
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(80)) {
    try {
      last = await f();
      if (last) return last;
    } catch (e) {
      last = e;
    }
  }
  throw new Error(`等不到：${what}（${last instanceof Error ? last.message : JSON.stringify(last)}）`);
}

/** 后端自己的协议，用来看真的结果。 */
class Backend {
  id = 0;
  pending = new Map();
  events = [];
  async open(url, token) {
    this.ws = new WebSocket(url, ["spaceknife.v1"]);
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
    await this.call("session.hello", { token, protocol: "1.1", client: { name: "dev-cleanup-test", version: "0", kind: "test" }, capabilities: [] });
    return this;
  }
  call(method, params = {}) {
    const id = ++this.id;
    return new Promise((ok, no) => (this.pending.set(id, { ok, no }), this.ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }))));
  }
}

/** 调试口上的一个页面。 */
export class Page {
  n = 0;
  pending = new Map();
  static async find(port, start) {
    const t = await until(async () => (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.url.startsWith(start)), `页面 ${start}`, 60);
    const p = new Page();
    p.ws = new WebSocket(t.webSocketDebuggerUrl);
    await new Promise((ok, no) => ((p.ws.onopen = ok), (p.ws.onerror = no)));
    p.ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      p.pending.get(m.id)?.(m);
      p.pending.delete(m.id);
    };
    return p;
  }
  call(method, params = {}) {
    return new Promise((ok, no) => {
      const late = setTimeout(() => no(new Error(`${method} 10 秒没有答复`)), 10_000);
      this.pending.set(++this.n, (m) => (clearTimeout(late), m.error ? no(new Error(m.error.message)) : ok(m.result)));
      this.ws.send(JSON.stringify({ id: this.n, method, params }));
    });
  }
  async eval(expression) {
    const r = await this.call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  }
  text = (selector = "body") => this.eval(`[...document.querySelectorAll(${JSON.stringify(selector)})].map((e) => e.innerText).join("\\n")`);
  has = (text) => this.eval(`document.body.innerText.includes(${JSON.stringify(text)})`);
  /** 一个元素的脚本：`selector`，或者写着这几个字（或以它为名字）的按钮。 */
  static pick = (what) => `(() => {
    const what = ${JSON.stringify(what)};
    let all = [];
    try { all = [...document.querySelectorAll(what)]; } catch {}
    if (!all.length) all = [...document.querySelectorAll("button, summary, [role=tab]")].filter((e) => (e.innerText.trim().startsWith(what) || e.getAttribute("aria-label") === what) && !e.disabled);
    return all.find((e) => e.getClientRects().length) ?? null;
  })()`;
  /** 真的鼠标点在元素上。造出来的点击不带焦点，所以先像用户点进面板那样把键盘交过去（`before`）。 */
  async click(what) {
    await this.before?.();
    const at = await until(() => this.eval(`(() => { const e = ${Page.pick(what)}; if (!e) return null; e.scrollIntoView({ block: "center" }); const r = e.getClientRects()[0]; return [r.left + Math.min(r.width / 2, 40), r.top + r.height / 2]; })()`), `能点的「${what}」`);
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await this.call("Input.dispatchMouseEvent", { type, x: at[0], y: at[1], button: type === "mouseMoved" ? "none" : "left", clickCount: 1 });
    await sleep(120);
  }
  async key(key, { code = key, vk, modifiers = 0, text } = {}) {
    const p = { key, code, windowsVirtualKeyCode: vk, modifiers, ...(text && { text }) };
    await this.call("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", ...p });
    await this.call("Input.dispatchKeyEvent", { type: "keyUp", ...p });
    await sleep(80);
  }
  async shot(file) {
    const { data } = await this.call("Page.captureScreenshot", { format: "png" });
    writeFileSync(file, Buffer.from(data, "base64"));
  }
  close = () => this.ws.close();
  /** 同样的一个页面，在 WebKit 里：Tauri 在 Linux（`port` 是检查器的）、macOS（是套接字的路径）上。 */
  static async webkit(port, start, place) {
    let w;
    if (process.platform === "darwin") {
      w = await until(() => new MacPage(start.startsWith("skplugin") ? "plugin" : "main", place).open(port), "测试程序的口子", 60);
      // （一个套接字问得到两边；插件的页面换了，答的就是新的那个）
      await until(async () => String((await w.evaluate("location.href")).result?.value).startsWith(start), `页面 ${start}`, 60);
    } else {
      const { socket } = await until(async () => (await targets(port)).find((x) => x.url.startsWith(start)), `页面 ${start}`, 60);
      w = await new WebKit(place).open(socket);
    }
    const p = new Page();
    p.call = (method, params) => w.call(method, params);
    p.close = () => (w.ws ? w.ws.close() : w.socket.end());
    return p;
  }
}

const freePort = () => new Promise((ok) => {
  const s = net.createServer().listen(0, "127.0.0.1", () => {
    const { port } = s.address();
    s.close(() => ok(port));
  });
});

/** 另外加给浏览器内核的参数（环境变量）：SKP_ELECTRON_ARGS 给 Electron，SK_GPU_ARGS 给 Tauri 的两种视图和
 *  无头的浏览器。开发机上用来让测试窗口都用核显（--force_low_power_gpu）。 */
const more = (name) => process.env[name]?.split(" ").filter(Boolean) ?? [];

/** @param o `shell`: electron / tauri；`cli`：后端（electron）；`app`：带调试口的 Tauri 程序；`home`：它的数据放哪；`env`：另外的环境变量 */
export async function startProgram({ shell, cli, app: file, home, env: extra = {} }) {
  const tauri = shell === "tauri";
  const webkit = tauri && process.platform !== "win32";
  const ready = join(home, "ready.json");
  rmSync(ready, { force: true });
  mkdirSync(home, { recursive: true });
  const env = { ...process.env, ...extra, SPACEKNIFE_HOME: home, SPACEKNIFE_READY_FILE: ready, SPACEKNIFE_SYSTEM_LOCALE: "zh-CN", SPACEKNIFE_LANGUAGE: undefined, ELECTRON_RUN_AS_NODE: undefined };
  const ports = tauri ? [await freePort(), await freePort()] : [];
  if (webkit && process.platform === "darwin") env.SPACEKNIFE_PROBE_PAGES = ports[0] = ports[1] = join(tmpdir(), `sk-dc-${process.pid}`); // （路径最长 103 个字符）
  else if (webkit) env.WEBKIT_INSPECTOR_HTTP_SERVER = `127.0.0.1:${(ports[1] = ports[0])}`;
  else if (tauri) Object.assign(env, Object.fromEntries(["SK_TEST_WEBVIEW_ARGS", "SK_TEST_PLUGIN_ARGS"].map((name, i) => [name, [`--remote-debugging-port=${ports[i]}`, ...more("SK_GPU_ARGS")].join(" ")])));
  else Object.assign(env, { SPACEKNIFE_UI: join(ROOT, "apps", "desktop", ".output", "public"), ...(cli && { SPACEKNIFE_CLI: resolve(cli) }) });
  const exe = tauri ? resolve(file) : createRequire(join(SHELL_DIR, "package.json"))("electron");
  const child = spawn(exe, tauri ? [] : [SHELL_DIR, "--remote-debugging-port=0", ...more("SKP_ELECTRON_ARGS")], { env, stdio: ["ignore", "pipe", "pipe"] });
  const lines = [];
  for (const s of [child.stdout, child.stderr]) s.on("data", (d) => lines.push(...String(d).split(/\r?\n/).filter(Boolean)));
  const app = { child, exit: null };
  child.once("exit", (c) => (app.exit = c ?? "?"));
  const info = await until(() => {
    if (app.exit !== null) throw new Error(`程序退出了 ${app.exit}：${lines.slice(-10).join("\n")}`);
    return existsSync(ready) && JSON.parse(readFileSync(ready, "utf8"));
  }, "程序起来", 60);
  app.backend = await new Backend().open(info.url, info.token);
  const mainPort = tauri ? ports[0] : await until(() => /DevTools listening on ws:\/\/[^:]+:(\d+)/.exec(lines.find((l) => l.startsWith("DevTools listening")) ?? "")?.[1], "调试口");
  app.main = webkit ? await Page.webkit(mainPort, "tauri://") : await Page.find(mainPort, tauri ? "http://tauri.localhost" : "app://");
  app.panel = async (id) => {
    // （真的鼠标要知道插件的视图在窗口里的哪里）
    const place = () => app.main.eval(`(() => { const r = document.querySelector(".plugin-place").getBoundingClientRect(); return [r.left, r.top]; })()`);
    const p = webkit ? await Page.webkit(mainPort, `skplugin://${id}`, place) : await Page.find(tauri ? ports[1] : mainPort, tauri ? `http://skplugin.${id}.localhost/` : `skplugin://${id}`);
    await until(() => p.eval(`document.readyState === "complete" && !!document.querySelector(".top select")`), "插件的页面");
    p.before = () => app.main.eval(`document.hasFocus() && (document.activeElement?.blur(), document.querySelector(".plugin-place")?.focus())`);
    return p;
  };
  await until(async () => (await app.backend.call("system.info")).sessions >= 2, "界面连上后端", 60);
  if (process.platform === "darwin") {
    // 没有「完全磁盘访问权限」时，开始扫描先问一句
    await app.backend.call("settings.update", { values: { "scan.protected_places": "allow" } });
    await forget(app.main.eval.bind(app.main));
  }
  await sleep(1000);
  app.stop = async () => {
    await Promise.race([app.backend.call("app.shutdown").catch(() => {}), sleep(3000)]);
    app.main.close();
    app.backend.ws.close();
    for (const end = Date.now() + 8000; app.exit === null && Date.now() < end; ) await sleep(100);
    if (app.exit === null) child.kill();
    await sleep(500);
  };
  return app;
}
