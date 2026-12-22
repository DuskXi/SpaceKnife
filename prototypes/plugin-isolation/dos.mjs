// 捣乱测试的汇总：主界面答话的延迟（捣乱前 / 捣乱中 / 拆掉之后），插件所在进程的 CPU、内存，拆掉后还在不在。
//   node dos.mjs <结果目录>
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
const dir = process.argv[2];
const rows = [];
for (const f of readdirSync(dir).filter((x) => x.endsWith(".json"))) {
  const r = JSON.parse(readFileSync(join(dir, f), "utf8"));
  const s = r.shellOutput;
  if (!s || ["probes", "gesture"].includes(r.test)) continue;
  const m = Object.fromEntries(s.evidence.filter((e) => e.kind === "mark").map((e) => [e.data, e.t]));
  const part = (a, b) => {
    const p = s.pings.filter(([t]) => t >= a && t < b);
    const got = p.map(([, d]) => d).filter((d) => d !== null).sort((x, y) => x - y);
    return p.length ? `中位 ${got[got.length >> 1] ?? "—"} / 最大 ${got.at(-1) ?? "—"} ms，没答 ${p.length - got.length}/${p.length}` : "没有数据";
  };
  // 各进程在「捣乱」和「拆掉后」两段里的 CPU 占用
  const wall = (k) => r.marks[k];
  const cpu = (a, b) => {
    const in_ = r.samples.filter((x) => x.t >= a && x.t <= b);
    if (in_.length < 2) return [];
    const first = new Map(in_[0].procs.map((p) => [p.pid, p]));
    const out = [];
    for (const p of in_.at(-1).procs) {
      const q = first.get(p.pid);
      const used = ((p.cpu - (q?.cpu ?? 0)) / ((in_.at(-1).t - in_[0].t) / 1000)) * 100;
      if (used > 40 || p.mb > 1200) out.push(`${p.name}${p.type ? `(${p.type})` : ""} ${Math.round(used)}% ${p.mb} MB`);
    }
    return out;
  };
  const memMax = Math.max(0, ...r.samples.flatMap((x) => x.procs.map((p) => p.mb)));
  rows.push({
    run: r.run, before: part(0, m.start), during: part(m.start, m.kill), after: part(m.kill + 1500, m.end),
    busy: cpu(wall("start"), wall("kill")).join("；") || "—", left: cpu((wall("end") ?? Infinity) - 5500, wall("end") ?? Infinity).join("；") || "没有",
    memMax, events: s.evidence.filter((e) => /gone|unresponsive|closed|failed|timeout|note|terminated/.test(e.kind)).map((e) => `${e.kind}@${e.t - m.start}:${JSON.stringify(e.data)}`).slice(0, 6).join(" "),
    mem: s.evidence.filter((e) => e.kind === "mem").at(-1)?.data, exit: r.exit,
  });
}
for (const x of rows) console.log(`## ${x.run}（退出 ${x.exit}）\n  之前：${x.before}\n  之中：${x.during}\n  拆掉后：${x.after}\n  忙的进程：${x.busy}\n  拆掉后还忙的：${x.left}\n  单个进程最大内存 ${x.memMax} MB；插件写到 ${x.mem ?? "—"}\n  ${x.events}`);
