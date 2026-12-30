// 在 happy-dom 里跑插件的整个页面（main.js 和界面），不用编译程序：审查用的测试拿它点按钮、看发出去了
// 什么。`sk` 是 host.mjs 的替身，联网到本机的假服务。真程序里的验收还是 run.mjs。
// 一个进程里只能开一次（页面的模块只载入一次），所以每个测试各用一个子进程：见 review.test.mjs。

import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { makeHost } from "./host.mjs";

/** happy-dom 在哪。没有就停，不跳过：跳过等于没有测，看着却是通过。 */
function happyDom() {
  try {
    return pathToFileURL(createRequire(join(ROOT, "apps/desktop/package.json")).resolve("happy-dom")).href;
  } catch (e) {
    throw new Error("没有 happy-dom：先在 apps/desktop 里 pnpm install --frozen-lockfile", { cause: e });
  }
}

const ROOT = join(import.meta.dirname, "../../..");
const WEB = join(ROOT, "plugins/spaceknife.ai-chat/web");
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** CI 的机器慢好多倍，又几份一起跑：等不到就算没过的时限，在那里放宽这么多倍。等到了就走，过的时候不会更慢。 */
export const PATIENCE = process.env.CI ? 10 : 1;
/** 等到 `f` 说好了；一直等不到也往下走，由后面的断言说哪里不对。断言「已经发生」的，等它，不要固定等多少毫秒。 */
export const eventually = (f) => until(f, "").catch(() => false);

/** 把钟停住再走：「提醒摆出来 0.7 秒以后再问就算看过了」（main.js 的 READ），机器停一下也会算进去，测「没来得及看」就要停着钟测。 */
const now = Date.now;
export const clock = { stop: () => ((at) => (Date.now = () => at))(now()), go: () => (Date.now = now) };

/** 不过的时候：页面上写着什么、收到了几个请求、哪几次没连上。光看哪一句不对，猜不出是没问出去还是没画出来。 */
export const scene = (fake) => `页面上：${globalThis.window?.document?.body?.textContent.replace(/\s+/g, " ").slice(-700) ?? "（没有打开）"}\n收到 ${fake.requests.length} 个请求；没连上的：${opened?.failed.join("、") || "没有"}`;
let opened = null;
export async function until(f, what, ms = 20_000) {
  for (const end = performance.now() + ms * PATIENCE; performance.now() < end; await sleep(10)) {
    const v = await f();
    if (v) return v;
  }
  throw new Error(`等不到：${what}`);
}

/** @param o `at`、`tools` 同 makeHost；`scan`：当前位置；`store`：打开之前就存着的；`reach`：地址在哪；`sk`：另外给的接口 */
export async function openPage({ at, tools, scan = null, store = {}, reach = {}, language = "zh-CN", keys = null, places = {}, sk: more = {} } = {}) {
  const { Window } = await import(happyDom());
  const window = new Window({ url: "http://plugin.test/" });
  for (const k of ["document", "location", "getSelection", "requestAnimationFrame", "HTMLElement", "Node"]) globalThis[k] = typeof window[k] === "function" && k !== "HTMLElement" && k !== "Node" ? window[k].bind(window) : window[k];
  globalThis.window = window;

  const host = makeHost({ at, tools });
  opened = host;
  Object.assign(host.places, places);
  if (keys) host.keys = keys; // 填过的密钥；不写就是 Claude、Gemini 都填过
  const listeners = new Map();
  const page = { doing: null, host, window, document: window.document, asked: [], revealed: [], hinted: [], saved: [], toasts: [], context: { language, theme: "light", scan } };
  Object.assign(host.sk, {
    context: async () => structuredClone(page.context),
    on(event, f) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(f);
      return () => listeners.get(event).delete(f);
    },
    endpoints: { get: async (id) => (host.at[id] && host.places[id]) || (host.at[id] ? { host: new URL(host.at[id]).host, reach: reach[id] ?? "loopback" } : null), ask: async (id) => void page.asked.push(id) },
    secrets: { has: async (id) => (page.keys ?? host.keys).has(id), ask: async (id) => void page.asked.push(id) },
    view: {
      reveal: async (x) => void page.revealed.push(x),
      hover: async (x) => (page.hinted.push(x), page.hint?.(x) ?? { shown: 1, nearest: 0, outside: 0 }), // （docs/plugins.md 第 5.6 节）
    },
    files: { save: async (x) => (page.saved.push(x), true) },
    toast: async (x) => void page.toasts.push(x),
    // （插件说自己在忙什么，docs/plugins.md 第 5.7 节）
    busy: { set: async (x) => void (page.doing = x), done: async () => void (page.doing = null) },
  });
  for (const [k, v] of Object.entries(store)) host.store.set(k, structuredClone(v));
  Object.assign(host.sk, more); // （测试另外给的接口）
  window.sk = host.sk;
  window.early = Object.assign([], { stop() {} });
  page.emit = (event, data) => {
    if (event === "context") page.context = data;
    for (const f of [...(listeners.get(event) ?? [])]) f(data);
  };
  // SK_SLOW=毫秒：每画一次多花这么久，像机器很忙时那样（插件会隔久一点再画，log.js 的 soon）。等得太死的测试这样必定不过
  const { Log } = await import(pathToFileURL(join(WEB, "ui/log.js")).href);
  const { soon, draw } = Log.prototype;
  Log.prototype.soon = function () {
    page.log = this;
    soon.call(this);
  };
  if (Number(process.env.SK_SLOW))
    Log.prototype.draw = function () {
      for (const end = performance.now() + Number(process.env.SK_SLOW); performance.now() < end; );
      draw.call(this);
    };
  await import(pathToFileURL(join(WEB, "main.js")).href);

  const all = (sel) => [...window.document.querySelectorAll(sel)];
  page.all = all;
  page.text = (sel = "body") => all(sel).map((e) => e.textContent).join("\n");
  /** 写着这几个字（或以它为名字）的按钮。 */
  page.button = (what) => all("button").find((b) => b.textContent.trim() === what || b.getAttribute("aria-label") === what) ?? null;
  page.click = (what) => {
    const b = typeof what === "string" ? page.button(what) : what;
    if (!b) throw new Error(`没有按钮「${what}」；有：${all("button").map((x) => x.textContent.trim() || x.getAttribute("aria-label")).join("、")}`);
    b.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
  };
  page.type = (text) => (window.document.querySelector(".composer textarea").value = text);
  page.ask = (text) => (page.type(text), page.click("发送"));
  page.busy = () => !!window.document.querySelector(".send.stop");
  /** 该画的都画上去了：字隔一帧才画；画得慢的时候，插件会隔久一点再画，最多 2 秒（log.js 的 soon）。 */
  const drawn = () => !page.log?.queued;
  page.idle = async () => (await until(() => !page.busy() && drawn(), "回答完"), await sleep(40), true);
  /** 答完了，「说能删的」那几处也核对完了：记号都在了。固定等多少毫秒不行，机器一忙就不够。 */
  page.settled = async () => (await until(() => !page.busy() && !page.doing && drawn(), "答完并核对完", 20_000), await sleep(40), true);
  return page;
}
