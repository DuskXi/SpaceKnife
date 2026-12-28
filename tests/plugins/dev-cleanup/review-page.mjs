// 审查用的架子：插件真的页面（web/）和真的接口脚本（v1.js）放进没有窗口的浏览器，查询走真的
// spaceknife-cli。只有外壳的那一半是这里替的：删除篮照 crates/sk-core/src/ops/basket.rs 的规则
// 记在内存里，什么都删不了；存文件只记下内容。
// 用哪个浏览器：环境变量 SK_TEST_BROWSER，没有就找本机的 Edge、Chrome。

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import { extname, join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "../../..");
const WEB = join(ROOT, "plugins/spaceknife.dev-cleanup/web");
const SDK = join(ROOT, "crates/sk-core/src/plugins/page");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
export const findBrowser = () =>
  [process.env.SK_TEST_BROWSER, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe", "/usr/bin/chromium", "/usr/bin/google-chrome"].find((p) => p && existsSync(p));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 和程序一样把用户文件夹换成 `~` 再给插件（crates/sk-server/src/plugins/api.rs 的 Home；默认就是开的）：
 *  答复里的 `home` 都换掉，参数里的换回来。 */
export const asHome = (home) => {
  const hide = (v) => (typeof v === "string" ? v.replaceAll(home, (m, at) => (/^[\\/]?$/.test(v[at + m.length] ?? "") ? "~" : m))
    : Array.isArray(v) ? v.map(hide) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === "name" && v.path === home ? "~" : hide(x)])) : v);
  const show = (v) => (typeof v === "string" ? v.replace(/^~(?=$|[\\/])/, () => home) : Array.isArray(v) ? v.map(show) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, show(x)])) : v);
  return { hide, show };
};

/** @param o `tools`：startTools()；`scan`：现在打开的扫描；`change(name, args, answer)`：改动某次答复；
 *  `look`：用户正在看哪里，`{ folder, selected }`，null 是没有在看扫描；`command`：打开它的命令；`heard(消息)`：页面发来的每一条；`busy`：
 *  程序自己画进度；
 *  `size`：窗口多大
 *  @returns 页面：`eval`、`until`、`basket`、`saved`、`context` */
export async function openPage({ tools, scan, home, language = "zh-CN", look = {}, command = null, size = "1000,900", change = async (_n, _a, answer) => answer(), heard = () => {}, busy = false }) {
  const site = http.createServer((q, a) => {
    const path = new URL(q.url, "http://x").pathname;
    const file = path.startsWith("/_sk/") ? join(SDK, path.slice(5)) : join(WEB, path === "/" ? "index.html" : path);
    if (!existsSync(file)) return void a.writeHead(404).end();
    // 程序自己画进度的接口（docs/plugins.md 第 5.7 节）：v1.js 里还没有时照说明补上，好先测页面这一半
    const text = (s) => (busy && path === "/_sk/v1.js" && !s.includes("busy:") ? s.replace("    files: { save },", '    files: { save },\n    busy: { set: (what) => call("busy.set", what), done: () => call("busy.done") },') : s);
    a.writeHead(200, { "content-type": `${TYPES[extname(file)] ?? "text/plain"}; charset=utf-8` }).end(text(readFileSync(file, "utf8")));
  });
  await new Promise((r) => site.listen(0, "127.0.0.1", r));
  const profile = join(home, "browser");
  rmSync(profile, { recursive: true, force: true });
  mkdirSync(profile, { recursive: true });
  const browser = spawn(findBrowser(), ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--disable-gpu", "--disable-background-networking", "--disable-component-update", "--disable-sync", `--window-size=${size}`, ...(process.env.SK_GPU_ARGS?.split(" ").filter(Boolean) ?? []), "about:blank"], { stdio: "ignore" });
  const gone = new Promise((r) => browser.once("exit", r));
  const portFile = join(profile, "DevToolsActivePort");
  for (let i = 0; !existsSync(portFile) && i < 200; i++) await sleep(50);
  await sleep(100);
  const port = readFileSync(portFile, "utf8").split("\n")[0];
  const target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page");
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, no) => ((ws.onopen = ok), (ws.onerror = no)));
  let n = 0;
  const pending = new Map();
  const cdp = (method, params = {}) => new Promise((ok, no) => (pending.set(++n, (m) => (m.error ? no(new Error(m.error.message)) : ok(m.result))), ws.send(JSON.stringify({ id: n, method, params }))));

  const page = { basket: [], saved: [], errors: [], context: { language, theme: "light", scan: look && { scan_id: scan.scan_id, folder: scan.roots[0], selected: "", ...look } } };
  const covers = (above, path) => path === above || path.startsWith(`${above}\\`) || path.startsWith(`${above}/`);
  /** 和 Basket::add_for 一样：上级已经在里面的并进去（merged）；下面有用户放的就拒绝。前三样是个数。 */
  const stage = ({ paths }) => {
    const out = { added: 0, merged: 0, already_covered: 0, refused: [] };
    for (const path of paths) {
      const into = page.basket.find((b) => b.kind !== "group" && covers(b.path, path));
      if (into) out.merged++;
      else if (page.basket.some((b) => !b.mine && covers(path, b.path))) out.refused.push({ path, reason: "里面有用户放的" });
      else page.basket.push({ path, kind: "dir", mine: true }), out.added++;
    }
    return { ...out, basket: { items: page.basket } };
  };
  const own = {
    deletion_basket: () => ({ items: page.basket }),
    stage_for_deletion: stage,
    unstage_own: () => {
      const taken_out = page.basket.filter((b) => b.mine).map((b) => b.path);
      page.basket = page.basket.filter((b) => !b.mine);
      return { taken_out, basket: { items: page.basket } };
    },
  };
  let text = "";
  const answer = async ({ call, args }) => {
    if (call === "context") {
      if (command) void page.tell("command", { id: command }), (command = null); // 程序在页面起来以后发给它
      return page.context;
    }
    if (call === "settings.get") return {};
    if (call === "tools.call") return change(args.name, args.args, async () => (own[args.name] ? own[args.name](args.args) : tools.call(args.name, args.args)));
    if (call === "files.part") return void (text += args.text) ?? {};
    if (call === "files.save") return page.saved.push({ name: args.name, text }), (text = ""), { saved: true };
    return {};
  };
  const tell = (m) => cdp("Runtime.evaluate", { expression: `window.__tell(${JSON.stringify(m)})` }).catch(() => {});
  ws.onmessage = async (e) => {
    const m = JSON.parse(e.data);
    if (m.id) return pending.get(m.id)?.(m), void pending.delete(m.id);
    if (m.method === "Runtime.exceptionThrown") page.errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    if (m.method !== "Runtime.bindingCalled") return;
    const c = JSON.parse(m.params.payload);
    heard(c);
    if (!c.call) return;
    try {
      await tell({ id: c.id, ok: (await answer(c)) ?? {} });
    } catch (x) {
      await tell({ id: c.id, error: { code: x.code ?? "FAILED", message: x.message } });
    }
  };
  await cdp("Runtime.enable");
  await cdp("Page.enable");
  await cdp("Runtime.addBinding", { name: "__post" });
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: `{ let f = () => {}; window.__tell = (m) => f(m); window.__sk = { post: (m) => window.__post(JSON.stringify(m)), listen: (g) => { f = g; } }; }` });
  await cdp("Page.navigate", { url: `http://127.0.0.1:${site.address().port}/` });
  page.eval = async (expression) => {
    const r = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  page.until = async (expression, seconds = 20) => {
    for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(50)) if (await page.eval(expression).catch(() => false)) return;
    throw new Error(`等不到：${expression}\n${await page.eval("document.body?.innerText").catch(() => "")}`);
  };
  page.ready = () => page.until(`document.body.innerText.includes("没有读文件内容") && !document.querySelector(".status").textContent`, 45);
  page.press = (words) => page.eval(`(() => { const b = [...document.querySelectorAll("button")].find((e) => e.getClientRects().length && e.innerText.trim().startsWith(${JSON.stringify(words)})); if (!b || b.disabled) return false; b.click(); return true; })()`);
  page.tell = (event, data) => tell({ event, data });
  /** 面板变成多大。 */
  page.resize = (width, height) => cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  page.shot = async () => Buffer.from((await cdp("Page.captureScreenshot", { format: "png" })).data, "base64");
  /** 等一件事，最多几毫秒；不留下计时器拖住进程。 */
  const within = (ms, what) => {
    let clock;
    return Promise.race([what, new Promise((r) => (clock = setTimeout(r, ms)))]).finally(() => clearTimeout(clock));
  };
  page.close = async () => {
    // （浏览器可能还没答复就断开了：只等答复会一直等下去）
    await within(3000, Promise.race([cdp("Browser.close").catch(() => {}), gone]));
    ws.close();
    await within(5000, gone);
    if (browser.exitCode === null) browser.kill();
    site.close();
  };
  return page;
}
