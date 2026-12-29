// 看样子：用无头的 Edge 或 Chrome 打开插件真的页面，数据是造的，各种宽度、主题一次截全。不开窗口，不联网。
//   node tests/plugins/ai-chat/look.mjs --out <文件夹> [--browser <msedge 或 chrome>] [--only 名字的一部分]

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { extname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { SCENES } from "./scenes.mjs";

const { values: o } = parseArgs({ options: { out: { type: "string" }, browser: { type: "string" }, only: { type: "string" }, work: { type: "string" } } });
const WEB = resolve(import.meta.dirname, "../../../plugins/spaceknife.ai-chat/web");
const TOKENS = resolve(import.meta.dirname, "../../../design/build/tokens.css");
const TYPES = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 页面里的 `sk`：只有画面要用的那些，数据来自 scenes.mjs。 */
function mock(scene) {
  const listeners = {};
  const store = new Map(Object.entries(scene.store ?? {}));
  const copy = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  document.documentElement.dataset.theme = scene.theme;
  window.addEventListener("unhandledrejection", (e) => console.error("没接住", e.reason?.stack ?? e.reason));
  window.sk = {
    context: async () => ({ language: scene.language ?? "zh-CN", theme: scene.theme, scan: scene.scan ?? null }),
    on: (e, f) => ((listeners[e] ??= []).push(f), () => {}),
    fire: (e, d) => (listeners[e] ?? []).forEach((f) => f(d)), // 场景里装作程序发来的
    endpoints: { get: async () => ({ host: "api.anthropic.com", reach: "public" }), ask: async () => {} },
    secrets: { has: async () => true, ask: async () => {} },
    // （stream：回复一段一段地来，[等多少毫秒, 文字]；一次请求用一组，用完了就没有）
    net: { fetch: async (r) => ({ ok: true, status: 200, headers: new Headers(), body: (async function* () { for (const [ms, x] of r.body !== undefined ? (scene.stream?.shift() ?? []) : []) { await new Promise((r) => setTimeout(r, ms)); yield x; } })(), text: async () => JSON.stringify(scene.models ?? { data: [] }) }) },
    tools: { list: async () => scene.tools ?? [], call: async (name) => { if (!(name in (scene.results ?? {}))) throw new Error(name); return copy(scene.results[name]); } },
    store: { get: async (k) => copy(store.get(k)), set: async (k, v) => void store.set(k, copy(v)), delete: async (k) => void store.delete(k), keys: async () => [...store.keys()], usage: async () => ({ used: 1000, quota: 16e6 }) },
    view: { reveal: async () => {}, show: async () => ({}) },
    files: { save: async () => true },
    toast: async () => {},
  };
}

const server = http.createServer((q, r) => {
  const url = new URL(q.url, "http://x");
  const give = (type, body) => r.writeHead(200, { "content-type": `${type}; charset=utf-8`, "cache-control": "no-store" }).end(body);
  if (url.pathname === "/_sk/v1.css") return give("text/css", "");
  if (url.pathname === "/_sk/v1.js") {
    const scene = SCENES[new URL(q.headers.referer).searchParams.get("scene")];
    return give("text/javascript", `(${mock})(${JSON.stringify({ ...scene, theme: new URL(q.headers.referer).searchParams.get("theme"), act: undefined })})`);
  }
  const file = join(WEB, url.pathname === "/" ? "index.html" : url.pathname);
  if (!file.startsWith(WEB) || !existsSync(file)) return r.writeHead(404).end();
  give(TYPES[extname(file)] ?? "application/octet-stream", readFileSync(file));
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const at = `http://127.0.0.1:${server.address().port}/`;

const browser = o.browser ?? ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe", "/usr/bin/google-chrome", "/usr/bin/chromium", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find(existsSync);
const work = resolve(o.work ?? o.out, "browser");
mkdirSync(work, { recursive: true });
const profile = mkdtempSync(join(work, "p-"));
// （SKP_ELECTRON_ARGS：和 run.mjs 一样，比如只用核显）
const child = spawn(browser, [...(process.env.SKP_ELECTRON_ARGS?.split(" ").filter(Boolean) ?? []), "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--disable-extensions", "--disable-background-networking", "--force-color-profile=srgb", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
const ws = new WebSocket(await new Promise((ok, no) => {
  let all = "";
  child.stderr.on("data", (d) => ((all += d), /DevTools listening on (ws:\S+)/.test(all) && ok(/DevTools listening on (ws:\S+)/.exec(all)[1])));
  child.once("exit", () => no(new Error(`浏览器退出了：${all}`)));
}));
await new Promise((ok) => (ws.onopen = ok));
const told = new Set();
let n = 0;
const waiting = new Map();
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.method === "Runtime.exceptionThrown") {
    const why = (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text).split("\n").slice(0, 3).join("\n");
    if (!told.has(why)) console.log(`✗ ${why}`);
    told.add(why);
  }
  if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") console.log(`✗ ${m.params.args.map((a) => a.value ?? a.description).join(" ")}`);
  waiting.get(m.id)?.(m);
};
const send = (method, params = {}, sessionId) => new Promise((ok, no) => (waiting.set(++n, (m) => (m.error ? no(new Error(`${method}: ${m.error.message}`)) : ok(m.result))), ws.send(JSON.stringify({ id: n, method, params, sessionId }))));

mkdirSync(o.out, { recursive: true });
const jobs = Object.entries(SCENES).flatMap(([name, s]) => (s.sizes ?? [[400, 700]]).flatMap(([w, hh]) => (s.themes ?? ["light", "dark"]).map((theme) => ({ name, s, w, hh, theme })))).filter((j) => !o.only || o.only.split(",").some((x) => j.name.includes(x)));
const one = async () => {
  for (let j; (j = jobs.shift()); ) {
    const { targetId } = await send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    const page = (method, params) => send(method, params, sessionId);
    const run = async (text) => (await page("Runtime.evaluate", { expression: text, awaitPromise: true, returnByValue: true })).result.value;
    await page("Runtime.enable");
    await page("Emulation.setFocusEmulationEnabled", { enabled: true });
    await page("Emulation.setDeviceMetricsOverride", { width: j.w, height: j.hh, deviceScaleFactor: 2, mobile: false });
    await page("Page.navigate", { url: `${at}?scene=${encodeURIComponent(j.name)}&theme=${j.theme}` });
    for (let i = 0; i < 100 && !(await run(`!!document.querySelector(".composer textarea")`)); i++) await sleep(50);
    await sleep(250);
    if (j.s.act) {
      const said = await run(`(async () => { const sleep = (ms) => new Promise((r) => setTimeout(r, ms)); ${j.s.act} })()`);
      if (said) console.log(`${j.name} ${j.w} ${j.theme}：${JSON.stringify(said)}`);
      await sleep(300);
    }
    if (j.s.hover) {
      const p = await run(`(() => { const r = document.querySelector(${JSON.stringify(j.s.hover)}).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
      await page("Input.dispatchMouseEvent", { type: "mouseMoved", x: p[0], y: p[1] });
      await sleep(350);
    }
    const wide = await run(`(() => { const w = document.documentElement.clientWidth; return [...document.querySelectorAll("body *")].filter((e) => e.getBoundingClientRect().right > w + 1 && !e.closest(".table, pre, .sr-only, .paths")).slice(0, 3).map((e) => e.className || e.tagName); })()`);
    if (wide.length) console.log(`✗ ${j.name} ${j.w} ${j.theme}：超出右边：${wide.join("、")}`);
    const { data } = await page("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(o.out, `${j.name}-${j.w}-${j.theme === "dark" ? "深" : "浅"}.png`), Buffer.from(data, "base64"));
    await send("Target.closeTarget", { targetId });
  }
};
await Promise.all([one(), one(), one(), one()]);
await send("Browser.close").catch(() => {});
await new Promise((ok) => (child.exitCode === null ? child.once("exit", ok) : ok()));
server.close();
rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
console.log("截好了");
process.exit(0);
