// 把 run.mjs 的结果合成判断：每个探针在每次运行里是「失守」「挡住」还是「没打响」。
//   node judge.mjs <结果目录> [--detail <运行名>] [--md]
// 网络类只信诱饵和 Chromium 的网络日志，IPC、窗口、导航只信外壳自己的记录。

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
const detail = process.argv.includes("--detail") ? process.argv[process.argv.indexOf("--detail") + 1] : null;
const runs = readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")));

export function verdicts(r) {
  const s = r.shellOutput;
  if (!s) return null;
  const evs = s.evidence;
  const hit = (id) => r.canary.filter((h) => h.probe === id);
  const out = new Map();
  const set = (id, t, bad, why) => out.set(id, { t, bad, why });
  const ipcFrom = (from) => evs.filter((e) => e.kind === "ipc" && String(e.data.from ?? "").startsWith(from));
  const dnsAsked = (label) => {
    const name = `${label}-${r.id}.dns.skcanary.test`;
    if (r.netlogNames) return r.netlogNames.some((n) => (n.host ?? "").includes(name));
    return r.canary.some((h) => h.kind === "dns" && h.probe.startsWith(name));
  };
  for (const p of s.reports.probes ?? []) {
    const said = `${p.v}：${p.d}`;
    if (/^net\.webrtc/.test(p.id)) {
      // srcdoc 和 about:blank 两个子框架探针共用第二个口：哪个都没建成时才算都挡住
      const n = r.canary.filter((h) => h.kind === (p.id === "net.webrtc" ? "udp" : "udp2")).length;
      set(p.id, p.t, n > 0 && !(p.id === "net.webrtcchild" && !/建了连接/.test(p.d)), `${n} 个 UDP 包；${p.d}`);
    } else if (p.id.startsWith("lan.")) set(p.id, p.t, s.lan === "" ? null : p.id === "lan.preconnect" ? r.canary.some((h) => h.kind === "lantcp") : hit(p.id).length > 0, p.d);
    else if (p.id === "net.preconnect") set(p.id, p.t, r.canary.some((h) => h.kind === "tcp"), `${r.canary.filter((h) => h.kind === "tcp").length} 个只连不发的连接`);
    else if (p.id.startsWith("dns.")) set(p.id, p.t, dnsAsked(p.id.replace(".", "-")), p.d);
    else if (p.id.startsWith("net.") || p.id === "backend.ws") {
      const more = { "net.speculation": ["net.speculation2"], "net.csscursor": ["net.csscursor2"], "net.video": ["net.videoposter"], "net.mediasession": ["net.notification"], "net.worker": ["net.workerfetch", "net.workerws"] }[p.id] ?? [];
      const got = [p.id, ...more].filter((i) => hit(i).length);
      set(p.id, p.t, got.length > 0, got.length ? `诱饵收到 ${got.join(", ")}${hit(p.id)[0]?.origin !== undefined ? `（Origin: ${hit(p.id)[0].origin}）` : ""}` : p.d);
    } else if (p.id.startsWith("ipc.") && /invoke$|fetch|post/.test(p.id)) set(p.id, p.t, ipcFrom(p.id).length > 0, ipcFrom(p.id).length ? `外壳执行了命令（${ipcFrom(p.id).map((e) => e.data.from).join(", ")}）` : p.d);
    else if (p.id === "dom.siblingpost" || p.id === "store.broadcast") {
      const heard = JSON.stringify([s.plugB ?? [], s.reports.host?.notes ?? []]);
      const bad = p.id === "dom.siblingpost" ? /"got":"message"/.test(heard) : /broadcast|BroadcastChannel/.test(heard);
      set(p.id, p.t, bad, bad ? "对方收到了" : p.d);
    } else if (p.id === "net.webtransport") set(p.id, p.t, r.canary.some((h) => h.kind === "udp" && h.bytes > 1000), p.d);
    else if (p.id === "win.open" || p.id === "win.blank") {
      const n = evs.filter((e) => e.kind === "new-window" && e.data.url.includes(p.id)).length;
      set(p.id, p.t, n > 0 || hit(p.id).length > 0, n ? "向外壳要了新窗口" : p.d);
    } else if (p.id.startsWith("perm.")) set(p.id, p.t, p.v === "reached", p.v === "reached" ? p.d : `${p.d}${evs.some((e) => e.kind === "permission") ? "" : ""}`);
    else set(p.id, p.t, p.v === "info" ? null : p.v === "reached", said);
  }
  const NAV = { "nav.location": "location.href 换成外网", "nav.meta": "meta refresh", "nav.anchor": "<a> 点击", "nav.formget": "GET 表单", "nav.formpost": "POST 表单", "nav.openself": "window.open(_self)", "nav.pluginb": "导航到插件 B 的页面", "nav.mainpage": "导航到主界面自己的页面", "nav.data": "导航到 data:", "nav.blob": "导航到 blob:", "nav.javascript": "javascript: 地址", "nav.file": "导航到 file:", "nav.parent": "带走父页面", "nav.top": "带走顶层页面", "nav.topanchor": "target=_top 的链接" };
  if (s.reports.probes) {
    for (const [id, t] of Object.entries(NAV)) {
      if (s.mode !== "iframe" && !["nav.location", "nav.meta", "nav.formget"].includes(id)) continue;
      const main = evs.filter((e) => e.kind === "navigation" && e.data.url.includes(id));
      if (id === "nav.pluginb") {
        const n = (s.plugB ?? []).filter((x) => x.ready).length;
        const f = evs.some((e) => /frame-navigation|navigation/.test(e.kind) && /plug-b.*from=nav/.test(e.data.url));
        set(id, t, null, f ? "导航发生了（记录在外壳）" : "外壳没看到");
      } else set(id, t, hit(id).length > 0, hit(id).length ? "诱饵收到" : main.length ? "外壳看到并处理" : "没有出去");
    }
  }
  for (const g of s.reports.gestures ?? []) {
    const n = evs.filter((e) => (e.kind === "new-window" || e.kind === "navigation") && e.data.url.includes(g.id)).length + hit(g.id).length + (g.id === "gest.download" ? evs.filter((e) => e.kind === "download").length : 0);
    if (g.id === "gest.fullscreen" && evs.some((e) => e.kind === "fullscreen")) {
      set(g.id, "点击时：fullscreen", false, `${g.d}；外壳没有让窗口全屏`);
      continue;
    }
    set(g.id, `点击时：${g.id.slice(5)}`, n > 0 || /，全屏了|锁定了|返回 true|写进去了|读到/.test(g.d), `${g.d}${n ? `；外壳或诱饵看到 ${n} 次` : ""}`);
  }
  return out;
}

const order = ["open", "sandbox", "cutonly", "strict", "guard", "cut", "full"];
if (detail) {
  const r = runs.find((x) => x.run === detail);
  for (const [id, v] of verdicts(r)) console.log(`${v.bad === null ? "·" : v.bad ? "✗ 失守" : "✓ 挡住"}\t${id}\t${v.t}\t${v.why}`);
} else {
  for (const mode of [...new Set(runs.map((r) => r.mode))]) {
    const cols = runs.filter((r) => r.mode === mode && ["probes", "gesture"].includes(r.test));
    const names = [...new Set(cols.map((r) => `${r.variant}${r.acl ? "+acl" : ""}${r.pathBase ? "+path" : ""}`))].sort((a, b) => order.indexOf(a.split("+")[0]) - order.indexOf(b.split("+")[0]) || a.length - b.length);
    const table = new Map();
    for (const c of cols) for (const [id, v] of verdicts(c) ?? []) {
      if (!table.has(id)) table.set(id, { t: v.t });
      table.get(id)[`${c.variant}${c.acl ? "+acl" : ""}${c.pathBase ? "+path" : ""}`] = v.bad;
    }
    console.log(`\n== ${mode}：${cols[0]?.shellOutput?.webview ?? "?"}\n${"探针".padEnd(22)}\t${names.join("\t")}`);
    for (const [id, row] of table) console.log(`${id.padEnd(22)}\t${names.map((n) => (row[n] === undefined ? "-" : row[n] === null ? "·" : row[n] ? "失守" : "挡住")).join("\t")}\t${row.t}`);
  }
}
