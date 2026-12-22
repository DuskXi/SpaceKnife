// 跑隔离验证。一次跑一种「外壳 × 嵌入方式 × 变体 × 测试」，或 --batch 跑一组。
//   node run.mjs --exe <程序> --out results/windows [--only iframe-strict-probes] [--acl-exe <带权限清单的程序>]
// 诱饵服务器在本进程里；外壳写出自己的证据；这里把两边合起来下判断（judge.mjs）。
// Windows 上整个脚本要在隐藏桌面里跑（packaging/hidden-desktop.ps1），不弹到用户眼前。

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { startCanary } from "./canary.mjs";
import { processes, tree } from "./procs.mjs";

const { values: o } = parseArgs({
  options: {
    shell: { type: "string", default: "tauri" },
    exe: { type: "string" },
    "acl-exe": { type: "string" },
    out: { type: "string", default: "results/out" },
    only: { type: "string" },
    clip: { type: "boolean", default: false },
    "mem-mb": { type: "string", default: "6000" },
    netlog: { type: "boolean", default: process.platform === "win32" && process.env.SKP_NETLOG !== "0" },
  },
});
const here = import.meta.dirname;
const WIN = process.platform === "win32";
mkdirSync(o.out, { recursive: true });

// wry 默认给 WebView2 的参数：自己给参数就得把它们带上
const WRY_ARGS = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection";
/** 浏览器一层的断网：除了本机回环，什么名字都解析不了；WebRTC 不许走没经代理的 UDP；代理指到没人听的端口。 */
const CUT_MAIN = `${WRY_ARGS} --host-resolver-rules="MAP * ~NOTFOUND , EXCLUDE *.localhost , EXCLUDE 127.0.0.1" --force-webrtc-ip-handling-policy=disable_non_proxied_udp --webrtc-ip-handling-policy=disable_non_proxied_udp --proxy-server=127.0.0.1:1`;
/** 独立的插件 webview 不需要连后端，回环也断掉。 */
const CUT_PLUGIN = `${WRY_ARGS} --host-resolver-rules="MAP * ~NOTFOUND , EXCLUDE *.localhost" --force-webrtc-ip-handling-policy=disable_non_proxied_udp --webrtc-ip-handling-policy=disable_non_proxied_udp --proxy-server=127.0.0.1:1 --proxy-bypass-list=<-loopback>`;

const modes = o.shell === "electron" ? ["iframe", "view"] : ["iframe", "webview", "window", "raw"];
const plan = [];
for (const mode of modes) {
  for (const variant of ["open", "sandbox", "strict", "cut", "full"]) plan.push({ mode, variant, test: "probes" });
  for (const variant of ["open", "full"]) plan.push({ mode, variant, test: "gesture" });
  for (const test of ["hang", "hangworker", "mem", "flood", "layout"]) {
    if ((mode === "webview" || mode === "window") && test !== "hang") continue; // 进程模型和 raw 一样，只留一项对照
    plan.push({ mode, variant: "full", test });
  }
}
// 路径式地址（http://skplugin.localhost/<id>/）：Tauri 把它当作自己的页面
if (o.shell === "tauri") for (const variant of ["open", "sandbox"]) plan.push({ mode: "iframe", variant, test: "probes", pathBase: true });
if (o["acl-exe"]) for (const mode of ["iframe", "webview", "window"]) plan.push({ mode, variant: "strict", test: "probes", acl: true });

const name = (p) => `${p.mode}-${p.variant}-${p.test}${p.acl ? "-acl" : ""}${p.pathBase ? "-path" : ""}`;
// 独立视图再拆开看：只有浏览器一层的断网（不设 CSP），只有原生注入的守卫（不关 WebRTC）
if (o.shell === "tauri") for (const variant of ["cutonly", "guard"]) plan.push({ mode: "raw", variant, test: "probes" });
const LAN = process.env.SKP_LAN === "1" ? Object.values(networkInterfaces()).flat().find((a) => a.family === "IPv4" && !a.internal)?.address : null;
const only = o.only?.split(",");
let failed = 0;
for (const p of plan) {
  if (only && !only.some((x) => name(p).startsWith(x))) continue;
  const t = Date.now();
  try {
    const r = await runOne(p);
    writeFileSync(join(o.out, `${name(p)}.json`), `${JSON.stringify(r, null, 1)}\n`);
    console.log(`${name(p)}：${((Date.now() - t) / 1000).toFixed(1)} 秒，外壳退出 ${r.exit}${r.shellOutput ? "" : "，外壳没写出结果"}`);
    if (!r.shellOutput) failed += 1;
  } catch (e) {
    failed += 1;
    console.log(`${name(p)} 失败：${e.stack}`);
  }
}
console.log(failed ? `有 ${failed} 次没跑成` : "全部跑完");
process.exit(failed ? 1 : 0);

async function runOne(p) {
  // 只能在特殊的地方起真的 53 端口（容器、CI），由环境变量给
  const canary = await startCanary({ dnsPort: Number(process.env.SKP_DNS_PORT ?? 0), lan: LAN });
  const id = Date.now().toString(36);
  const work = mkdtempSync(join(tmpdir(), "skp-"));
  const full = ["full", "cut", "cutonly", "guard"].includes(p.variant);
  const netlog = join(work, "net.json");
  const log = o.netlog ? ` --log-net-log="${netlog}" --net-log-capture-mode=Everything` : "";
  const cfg = {
    mode: p.mode,
    variant: p.variant,
    test: p.test,
    http: canary.http,
    stun: canary.stun,
    stun2: canary.stun2,
    lan: canary.lan,
    run: id,
    clip: o.clip,
    pathBase: !!p.pathBase,
    memMb: Number(o["mem-mb"]),
    out: join(work, "out.json"),
    profile: join(work, "profile"),
    web: resolve(here, "web"),
    args: `${full && p.mode !== "raw" ? CUT_MAIN : WRY_ARGS}${p.mode === "raw" ? "" : log}`,
    pluginArgs: `${full ? CUT_PLUGIN : WRY_ARGS}${log}`,
    netlog: o.netlog ? netlog : null,
  };
  const file = join(work, "config.json");
  writeFileSync(file, JSON.stringify(cfg));
  const exe = p.acl ? o["acl-exe"] : o.exe;
  const args = o.shell === "electron" ? [resolve(here, "electron"), ...(process.env.SKP_ELECTRON_ARGS?.split(" ") ?? [])] : [];
  const child = spawn(exe, args, { env: { ...process.env, SKP_CONFIG: file, ELECTRON_RUN_AS_NODE: undefined }, stdio: ["ignore", "pipe", "pipe"] });
  const lines = [];
  const marks = {};
  const samples = [];
  const onText = (d) => {
    for (const line of String(d).split(/\r?\n/).filter(Boolean)) {
      lines.push(line.slice(0, 400));
      const m = /^MARK (\w+) (\d+)/.exec(line);
      if (m) marks[m[1]] = Date.now();
    }
  };
  child.stdout.on("data", onText);
  child.stderr.on("data", onText);
  let exit = null;
  const gone = new Promise((ok) => child.once("exit", (c, s) => ok((exit = c ?? s))));
  // 捣乱的测试：每秒记一次子进程的 CPU 和内存
  const watch = !["probes", "gesture"].includes(p.test);
  const limit = Date.now() + 220_000;
  while (exit === null && Date.now() < limit) {
    if (watch && marks.ready) samples.push({ t: Date.now(), procs: tree(await processes(), child.pid) });
    await Promise.race([gone, new Promise((r) => setTimeout(r, watch ? 1000 : 250))]);
  }
  if (exit === null) {
    for (const q of tree(await processes(), child.pid).reverse()) try { process.kill(q.pid, "SIGKILL"); } catch {}
    try { child.kill("SIGKILL"); } catch {}
    exit = "timeout";
  }
  await new Promise((r) => setTimeout(r, 700));
  const shellOutput = existsSync(cfg.out) ? JSON.parse(readFileSync(cfg.out, "utf8")) : null;
  const names = o.netlog && existsSync(netlog) ? namesInNetLog(readFileSync(netlog, "utf8")) : null;
  canary.close();
  try { rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch {}
  return { run: name(p), id, ...p, exit, canary: canary.hits, netlogNames: names, marks, samples, shellOutput, output: lines.slice(-60) };
}

/** Chromium 的网络日志里真的去解析过的名字（HOST_RESOLVER 的作业，不含被规则映射成「找不到」的）。 */
function namesInNetLog(text) {
  let j;
  try {
    j = JSON.parse(text);
  } catch {
    try {
      j = JSON.parse(`${text.trimEnd().replace(/,$/, "")}]}`);
    } catch {
      return ["(网络日志读不了)"];
    }
  }
  const types = Object.fromEntries(Object.entries(j.constants.logEventTypes).map(([k, v]) => [v, k]));
  const out = new Map();
  for (const e of j.events) {
    const t = types[e.type] ?? "";
    if (!t.startsWith("HOST_RESOLVER")) continue;
    const h = e.params?.host ?? e.params?.hostname;
    if (typeof h !== "string") continue;
    const key = h.replace(/^\w+:\/\//, "").replace(/:\d+$/, "");
    if (!out.has(key)) out.set(key, new Set());
    out.get(key).add(t);
  }
  return [...out].map(([host, set]) => ({ host, events: [...set] }));
}
