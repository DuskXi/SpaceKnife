// 不开窗口，走程序真的后端：起一份 spaceknife-cli serve，像 Electron 外壳那样打开插件的视图，把它的通道交给
// 程序自己的 v1.js。得到的 `sk` 和插件页面里的一样，工具、权限、删除篮、联网代发全是真的。
// 一个进程里只能有一份（插件的核心代码认全局的 `sk`）。

import { spawn } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import vm from "node:vm";

const ROOT = join(import.meta.dirname, "../../..");
const ID = "lenny.ai-chat";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** @param o `cli`：程序；`work`：放数据的文件夹；`claude`：插件的 Claude 地址在哪；`permissions`：给哪些 */
export async function openBackend({ cli, work, claude, permissions }) {
  const home = join(work, "home");
  mkdirSync(home, { recursive: true });
  const token = [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const child = spawn(cli, ["serve", "--token-stdin", "--log-format", "plain", "--plugin-views"], { env: { ...process.env, SPACEKNIFE_HOME: home, SPACEKNIFE_LANGUAGE: "zh-CN" }, stdio: ["pipe", "pipe", "ignore"] });
  child.stdin.write(`${token}\n`);
  const ready = await new Promise((ok, no) => {
    child.once("exit", (c) => no(new Error(`后端退出了 ${c}`)));
    createInterface({ input: child.stdout }).on("line", (l) => l.includes('"ready"') && ok(JSON.parse(l)));
  });

  const ws = new WebSocket(ready.url, ["spaceknife.v1"]);
  ws.binaryType = "arraybuffer";
  const waiting = new Map();
  let ids = 0;
  ws.onmessage = (e) => {
    if (typeof e.data !== "string") return;
    const m = JSON.parse(e.data);
    // 放进删除篮之前程序会问：让不让放，窗口的替身（window.mjs）已经答过了
    if (m.method === "plugin.ask" && m.params.what === "stage") return void call("plugin.answer", { view: m.params.view, request: m.params.request, path: null, may: { allow: true, remember: false } });
    const p = waiting.get(m.id);
    waiting.delete(m.id);
    if (m.error) p?.no(new Error(m.error.message));
    else p?.ok(m.result);
  };
  await new Promise((ok, no) => ((ws.onopen = ok), (ws.onerror = () => no(new Error("连不上后端")))));
  const call = (method, params = {}) => new Promise((ok, no) => (waiting.set(++ids, { ok, no }), ws.send(JSON.stringify({ jsonrpc: "2.0", id: ids, method, params }))));
  await call("session.hello", { token, protocol: "1.1", client: { name: "ai-chat-real", version: "0", kind: "test" }, capabilities: [] });

  // 从本地装的不能用官方的 id 和名字；写死的地址不许是本机，这里改成由用户填
  const dir = join(work, "plugin");
  cpSync(join(ROOT, "plugins", "spaceknife.ai-chat"), dir, { recursive: true });
  const toml = join(dir, "plugin.toml");
  writeFileSync(toml, readFileSync(toml, "utf8").replace('id = "spaceknife.ai-chat"', `id = "${ID}"`).replace('author = "SpaceKnife"', 'author = "Lenny"').replace('host = ">=0.3.8"', 'host = ">=0.3.7"').replace(/^(url|optional) = .*\n/gm, ""));
  const seen = await call("plugin.inspect", { path: dir });
  if (seen.problems.length) throw new Error(seen.problems.join("；"));
  await call("settings.update", { values: { "plugins.enabled": true, "general.update_check": false } });
  await call("plugin.install", { preview_id: seen.preview_id, permissions: Object.fromEntries(permissions.map((p) => [p, true])), hide_home: true });
  await call("plugin.endpoint", { id: ID, endpoint: "claude", url: claude });
  // 没填密钥插件就不发；真的密钥由转发口换上
  await call("plugin.secret", { id: ID, secret: "claude-key", value: "not-the-real-key" });

  const http = ready.url.replace(/^ws/, "http").replace(/\/v1$/, "");
  const opened = await fetch(`${http}/sk/plugins/${ID}`, { method: "POST", headers: { authorization: `Bearer ${token}` } });
  if (!opened.ok) throw new Error(`打不开插件：${opened.status} ${await opened.text()}`);
  const view = await opened.json();
  const auth = { authorization: `Bearer ${view.token}` };
  const channel = new WebSocket(`${http.replace(/^http/, "ws")}/sk/plugins/${view.view}/channel`, { headers: auth });
  await new Promise((ok, no) => ((channel.onopen = ok), (channel.onerror = () => no(new Error("连不上插件的通道")))));
  let receive = null;
  const early = [];
  channel.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if ("ping" in m) channel.send(JSON.stringify({ pong: m.ping }));
    else if (receive) receive(m);
    else early.push(m);
  };
  // （没有窗口：焦点、按键这些都不会来，查有没有在打字也总是没有）
  const nobody = { addEventListener() {}, removeEventListener() {} };
  const window = { ...nobody, __sk: { post: (m) => channel.send(JSON.stringify(m)), listen: (f) => ((receive = f), early.splice(0).forEach(f)) } };
  const document = { ...nobody, documentElement: { dataset: {} }, readyState: "complete", activeElement: null, hasFocus: () => false, adoptedStyleSheets: [] };
  globalThis.CSSStyleSheet ??= class { replaceSync() {} }; // （样式也没有地方用）
  const v1 = await (await fetch(`${http}/sk/plugins/${view.view}/files/_sk/v1.js`, { headers: auth })).text();
  vm.runInThisContext(`((window, document, requestAnimationFrame) => {${v1}\n})`)(window, document, (f) => setTimeout(f, 0));
  globalThis.sk = window.sk;

  const b = {
    call,
    /** 扫描一个文件夹，像用户那样打开它的视图。 */
    async scan(root) {
      let s = await call("scan.start", { roots: [root], method: "hard", auto_snapshot: false });
      while (s.state !== "done") {
        if (s.state === "failed") throw new Error("扫描失败");
        await sleep(100);
        s = await call("scan.status", { scan_id: s.scan_id });
      }
      const v = await call("view.open", { scan_id: s.scan_id, viewport: { width: 800, height: 600, dpr: 1 } });
      b.scanId = s.scan_id;
      b.viewId = v.state.view_id;
      await b.select(null);
      return s;
    },
    /** 选中一项（null：都不选），告诉插件。 */
    async select(path) {
      const key = path ? (await call("tree.find", { scan_id: b.scanId, path })).node.id : null;
      await call("view.select", { view_id: b.viewId, key });
      await call("plugin.context", { theme: "light", view_id: b.viewId });
    },
    basket: async () => (await call("basket.list")).items,
    emptyBasket: async () => call("basket.remove", { ids: (await call("basket.list")).items.map((i) => i.id) }),
    async close() {
      channel.close();
      await Promise.race([call("app.shutdown").catch(() => {}), sleep(2000)]);
      ws.close();
      child.kill();
    },
  };
  return b;
}
