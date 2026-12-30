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
/** Linux 上先找 Google Chrome：Ubuntu 24.04 不让没有登记的程序自己建沙箱，GitHub 的机器上 /usr/bin/chromium
 *  正是这样的一份，起不来。 */
export const findBrowser = () =>
  [process.env.SK_TEST_BROWSER, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p && existsSync(p));
/** 容器里、CI 上，浏览器的沙箱不一定起得来。只有测试这样起它，打开的也只有这个插件自己的页面。 */
const UNBOXED = process.platform === "linux" && (process.env.CI || process.getuid() === 0) ? ["--no-sandbox"] : [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** CI 的机器慢好多倍，又几份一起跑：等不到就算没过的时限，在那里放宽这么多倍。等到了就走，过的时候不会更慢。 */
const PATIENCE = process.env.CI ? 10 : 1;
/** 等到 `f` 说好了；一直等不到就答 false，由后面的断言说哪里不对。断言「已经发生」的，等它，不要固定等多少毫秒。 */
export async function eventually(f, seconds = 20) {
  for (const end = Date.now() + seconds * 1000 * PATIENCE; Date.now() < end; await sleep(50)) if (await f()) return true;
  return false;
}

/** 和程序一样把用户文件夹换成 `~` 再给插件（crates/sk-server/src/plugins/api.rs 的 Home；默认就是开的）：
 *  答复里的 `home` 都换掉，参数里的换回来。 */
export const asHome = (home) => {
  const hide = (v) => (typeof v === "string" ? v.replaceAll(home, (m, at) => (/^[\\/]?$/.test(v[at + m.length] ?? "") ? "~" : m))
    : Array.isArray(v) ? v.map(hide) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === "name" && v.path === home ? "~" : hide(x)])) : v);
  const show = (v) => (typeof v === "string" ? v.replace(/^~(?=$|[\\/])/, () => home) : Array.isArray(v) ? v.map(show) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, show(x)])) : v);
  return { hide, show };
};

/** 等一件事，最多几毫秒；不留下计时器拖住进程。 */
const within = (ms, what) => {
  let clock;
  return Promise.race([what, new Promise((r) => (clock = setTimeout(r, ms)))]).finally(() => clearTimeout(clock));
};

/** 同时最多几个页面；再开就先关最早的。 */
const MOST = 2;
/** 开着的页面，最早的在前。 */
const pages = [];
/** 这个进程的浏览器（一个 Promise），开第一个页面时才起。**一份测试只有一个**：一个浏览器要十来个进程、
 *  几百 MB，每条测试各开一个、最后才关的时候，攒到过 313 个进程、14 GB（2026-12-29）。 */
let browser = null;

/** 用管道控制它，不用端口：测试的进程不管怎么结束，管道一断它就自己退，不会留下。 */
async function startBrowser(home) {
  const profile = join(home, "browser");
  rmSync(profile, { recursive: true, force: true });
  mkdirSync(profile, { recursive: true });
  const child = spawn(findBrowser(), ["--headless=new", "--remote-debugging-pipe", "--no-startup-window", `--user-data-dir=${profile}`, "--no-first-run", "--disable-gpu", "--disable-extensions", "--disable-breakpad", "--disable-background-networking", "--disable-component-update", "--disable-sync", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", ...UNBOXED, ...(process.env.SK_GPU_ARGS?.split(" ").filter(Boolean) ?? [])], { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] });
  const [to, from] = child.stdio.slice(3);
  let said = ""; // 起不来时，原因只写在这里
  child.stderr.on("data", (d) => (said = (said + d).slice(-2000)));
  const [pending, sessions] = [new Map(), new Map()]; // 等着答复的；每个页面听自己的消息
  const gone = new Promise((r) => {
    const end = () => {
      for (const { no } of pending.values()) no(new Error(`浏览器没有了：${said}`));
      pending.clear();
      browser = null;
      r();
    };
    child.once("exit", () => setTimeout(end, 100)).once("error", end); // （它最后说的可能还在路上）
  });
  for (const pipe of [to, from]) pipe.on("error", () => {});
  let n = 0;
  const cdp = (method, params = {}, sessionId = undefined) => new Promise((ok, no) => (pending.set(++n, { ok, no }), to.write(`${JSON.stringify({ id: n, method, params, sessionId })}\0`)));
  let rest = [];
  from.on("data", (data) => {
    for (let end; (end = data.indexOf(0)) >= 0; data = data.subarray(end + 1)) {
      const m = JSON.parse(Buffer.concat([...rest, data.subarray(0, end)]).toString());
      rest = [];
      if (!m.id) sessions.get(m.sessionId)?.(m);
      else if (m.error) pending.get(m.id)?.no(new Error(m.error.message));
      else pending.get(m.id)?.ok(m.result);
      pending.delete(m.id);
    }
    rest.push(data);
  });
  const site = http.createServer((q, a) => {
    const path = new URL(q.url, "http://x").pathname;
    const file = path.startsWith("/_sk/") ? join(SDK, path.slice(5)) : join(WEB, path === "/" ? "index.html" : path);
    if (!existsSync(file)) return void a.writeHead(404).end();
    a.writeHead(200, { "content-type": `${TYPES[extname(file)] ?? "text/plain"}; charset=utf-8` }).end(readFileSync(file, "utf8"));
  });
  site.keepAliveTimeout = 0; // （不然它可能正好在页面要用的时候断开）
  const close = async () => {
    // （它可能还没答复就断开了：只等答复会一直等下去）
    await within(3000, Promise.race([cdp("Browser.close").catch(() => {}), gone]));
    to.destroy();
    await within(5000, gone);
    if (child.exitCode === null) child.kill();
    site.close();
    site.closeAllConnections();
  };
  const me = { cdp, sessions, close };
  try {
    await new Promise((r) => site.listen(0, "127.0.0.1", r));
    me.address = `http://127.0.0.1:${site.address().port}/`;
    if (!(await within(20_000 * PATIENCE, cdp("Browser.getVersion")))) throw new Error(`浏览器 ${20 * PATIENCE} 秒没有起来：${said}`);
    return me;
  } catch (e) {
    await close();
    throw e;
  }
}

/** 开着的页面都关掉。 */
export async function closePages() {
  while (pages.length) await pages[0].close();
}
/** 连浏览器一起关掉。每份测试的 `after` 里要有。 */
export async function closeBrowser() {
  await closePages();
  await (await browser?.catch(() => null))?.close();
}
/** 一条测试：测完当场关掉它开的页面，不管过没过。 */
export const closing = (run) => async (t) => {
  try {
    await run(t);
  } finally {
    await closePages();
  }
};

/** @param o `tools`：startTools()；`scan`：现在打开的扫描；`home`：浏览器的数据放哪（一个进程里第一次说的算）；
 *  `change(name, args, answer)`：改动某次答复；
 *  `look`：用户正在看哪里，`{ folder, selected }`，null 是没有在看扫描；`command`：打开它的命令；`heard(消息)`：页面发来的每一条；`answers`：
 *  别的调用怎么答，`{ "view.reveal": (args) => … }`；
 *  `size`：窗口多大
 *  @returns 页面：`eval`、`until`、`basket`、`saved`、`context`、`close` */
export async function openPage({ tools, scan, home, language = "zh-CN", look = {}, command = null, size = "1000,900", change = async (_n, _a, answer) => answer(), heard = () => {}, answers = {} }) {
  while (pages.length >= MOST) await pages[0].close();
  const { cdp: ask, sessions, address } = await (browser ??= startBrowser(home));
  // 一个页面一个隐身的上下文：存的东西、窗口都各是各的
  const { browserContextId } = await ask("Target.createBrowserContext", { disposeOnDetach: true });
  const { targetId } = await ask("Target.createTarget", { url: "about:blank", browserContextId });
  const { sessionId } = await ask("Target.attachToTarget", { targetId, flatten: true });
  const cdp = (method, params) => ask(method, params, sessionId);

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
    if (answers[call]) return answers[call](args);
    if (call === "settings.get") return {};
    if (call === "tools.call") return change(args.name, args.args, async () => (own[args.name] ? own[args.name](args.args) : tools.call(args.name, args.args)));
    if (call === "files.part") return void (text += args.text) ?? {};
    if (call === "files.save") return page.saved.push({ name: args.name, text }), (text = ""), { saved: true };
    return {};
  };
  const tell = (m) => cdp("Runtime.evaluate", { expression: `window.__tell(${JSON.stringify(m)})` }).catch(() => {});
  sessions.set(sessionId, async (m) => {
    if (m.method === "Runtime.exceptionThrown") page.errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    if (m.method !== "Runtime.bindingCalled") return;
    const c = JSON.parse(m.params.payload);
    heard(c.busy ? { call: "busy.set", args: c.busy } : c.idle ? { call: "busy.done" } : c); // （这两样不是调用，写成一样的好数）
    if (!c.call) return;
    try {
      await tell({ id: c.id, ok: (await answer(c)) ?? {} });
    } catch (x) {
      await tell({ id: c.id, error: { code: x.code ?? "FAILED", message: x.message } });
    }
  });
  let closed = null;
  page.close = () => (closed ??= (async () => {
    pages.splice(pages.indexOf(page), 1);
    sessions.delete(sessionId);
    await within(5000, ask("Target.disposeBrowserContext", { browserContextId }).catch(() => {}));
  })());
  pages.push(page);
  /** 面板变成多大。 */
  page.resize = (width, height) => cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  await page.resize(...size.split(",").map(Number));
  await cdp("Emulation.setFocusEmulationEnabled", { enabled: true }); // （两个页面都像在眼前）
  await cdp("Runtime.enable");
  await cdp("Page.enable");
  await cdp("Runtime.addBinding", { name: "__post" });
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: `{ let f = () => {}; window.__tell = (m) => f(m); window.__sk = { post: (m) => window.__post(JSON.stringify(m)), listen: (g) => { f = g; } }; }` });
  await cdp("Page.navigate", { url: address });
  page.eval = async (expression) => {
    const r = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  page.until = async (expression, seconds = 20) => {
    for (const end = Date.now() + seconds * 1000 * PATIENCE; Date.now() < end; await sleep(50)) if (await page.eval(expression).catch(() => false)) return;
    throw new Error(`等不到：${expression}\n${await page.eval("document.body?.innerText").catch(() => "")}`);
  };
  page.ready = () => page.until(`document.body.innerText.includes("没有读文件内容") && !document.querySelector(".top .icon-btn").disabled`, 45);
  page.press = (words) => page.eval(`(() => { const b = [...document.querySelectorAll("button")].find((e) => e.getClientRects().length && e.innerText.trim().startsWith(${JSON.stringify(words)})); if (!b || b.disabled) return false; b.click(); return true; })()`);
  page.tell = (event, data) => tell({ event, data });
  page.shot = async () => Buffer.from((await cdp("Page.captureScreenshot", { format: "png" })).data, "base64");
  await page.until(`document.querySelector(".news")`); // （载入不成的，在这里就说）
  return page;
}
