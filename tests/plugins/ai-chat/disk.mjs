// 造出来的一块盘，给图表的测试和截图用：照程序工具的样子回答，数字前后对得上。

const GB = 2 ** 30;
const DAY = 86400;
export const NOW = Date.parse("2026-12-28T12:00:00Z") / 1000;
const H = "D:\\ml";
/** 能清理的：文件夹的名字，或者 `它的上一层\\*`，和是什么。 */
const CLEAN = { "envs\\*": "Python 虚拟环境", cache: "缓存", logs: "日志" };
/** [路径, 大小, 几天前改过, 类别, 几个文件] */
const FILES = [
  ...Array.from({ length: 24 }, (_, i) => [`${H}\\runs\\exp${(i % 6) + 1}\\step-${(i + 1) * 1000}.ckpt`, (2 + (i % 5) * 1.7) * GB, 12 + i * 14, "data", 1]),
  ...Array.from({ length: 5 }, (_, i) => [`${H}\\models\\llm-${["7b", "13b", "34b", "70b", "8b"][i]}\\model.safetensors`, [13, 25, 64, 131, 15][i] * GB, 40 + i * 90, "data", 1]),
  ...["old-py38", "torch21", "work"].map((n, i) => [`${H}\\envs\\${n}\\site-packages.bin`, [9, 14, 11][i] * GB, [900, 420, 15][i], "code", 12000 + i * 4000]),
  [`${H}\\datasets\\images.tar`, 88 * GB, 300, "archive", 1],
  [`${H}\\datasets\\video.mkv`, 41 * GB, 610, "video", 1],
  [`${H}\\notes.txt`, 4096, 2, "doc", 1],
];
/** 一块盘的工具。`files` 像上面那样；`total`、`free`：装着它的那个盘；`cleanup`：能清理的文件夹（名字）和是什么；
 *  `older`：另有以前的一次扫描 `old`。 */
export function diskOf(H, SOME, { total = 1000 * GB, free = 380 * GB, cleanup = CLEAN, older = false } = {}) {
  const FILES = SOME.map(([path, bytes, ...more]) => [path, Math.round(bytes), ...more]);
  const text = (b) => (b >= GB ? `${(b / GB).toFixed(1)} GB` : `${Math.round(b / 1024)} KB`);
  const under = (path) => FILES.filter(([p]) => p === path || p.startsWith(`${path}\\`));
  const add = (l, k) => l.reduce((n, f) => n + f[k], 0);
  const item = (path) => {
    const l = under(path);
    if (!l.length) throw Object.assign(new Error(`${path} is not in scan s1 (paths are absolute, as the system writes them)`), { code: "INVALID_PARAMS" });
    const file = l.length === 1 && l[0][0] === path;
    return { path, name: path.split("\\").at(-1), kind: file ? "file" : "dir", size_on_disk: add(l, 1), size_on_disk_text: text(add(l, 1)), files: add(l, 4), modified: new Date((NOW - Math.min(...l.map((f) => f[2])) * DAY) * 1000).toISOString() };
  };
  const children = (path) => [...new Set(under(path).map(([p]) => p.slice(path.length + 1).split("\\")[0]).filter(Boolean))].map((n) => item(`${path}\\${n}`)).sort((a, b) => b.size_on_disk - a.size_on_disk);
  const mask = (m) => new RegExp(`^${m.replace(/[.+^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*").replaceAll("?", ".")}$`, "i");

  /** 程序的几个工具，照样子答。 */
  const tools = {
    list_children: { run: ({ scan_id, path = H, limit = 100 }) => {
      if (item(path).kind === "file") throw Object.assign(new Error(`${path} is not a folder`), { code: "INVALID_PARAMS" });
      // 以前的那次扫描：少几个检查点，多一个后来删掉的
      const all = children(path).map((i) => (older && scan_id === "old" ? { ...i, size_on_disk: i.size_on_disk * (i.name === "runs" ? 0.4 : i.name === "envs" ? 1.5 : 1) } : i));
      if (older && scan_id === "old" && path === H) all.push({ path: `${H}\\trash`, name: "trash", kind: "dir", size_on_disk: 30 * GB, size_on_disk_text: "30.0 GB" });
      return { folder: { path, size_on_disk: all.reduce((n, i) => n + i.size_on_disk, 0), files: add(under(path), 4) }, total: all.length, items: all.slice(0, limit) };
    } },
    describe: { run: ({ path = H, top = 10 }) => {
      const i = item(path);
      const kinds = [...new Set(under(path).map((f) => f[3]))].map((k) => [k, under(path).filter((f) => f[3] === k)]);
      if (i.kind === "file") return { ...i, class: under(path)[0][3] };
      return { ...i, folders: 3, item_count: children(path).length, largest_items: children(path).slice(0, top), largest_files: under(path).map(([p]) => item(p)).sort((a, b) => b.size_on_disk - a.size_on_disk).slice(0, top), by_class: kinds.map(([k, l]) => ({ class: k, size_on_disk: add(l, 1), files: add(l, 4) })).sort((a, b) => b.size_on_disk - a.size_on_disk) };
    } },
    find: { run: ({ path = H, query, limit = 50 }) => {
      const masks = [];
      const within = []; // `\\名字`：在叫这个名字的文件夹里
      let older = 0;
      let least = 0;
      let most = Infinity;
      for (const q of query.split(";").map((x) => x.trim()).filter(Boolean)) {
        const m = /^m>(\d+)(min|d)$/.exec(q);
        const large = /^>=?(\d+)(b|kb|mb|gb)$/.exec(q);
        const small = /^<(\d+)(b|kb|mb|gb)$/.exec(q);
        const unit = (x) => x[1] * { b: 1, kb: 1024, mb: 2 ** 20, gb: GB }[x[2]];
        if (large) least = Math.max(least, unit(large));
        else if (small) most = Math.min(most, unit(small));
        else if (m) older = Math.max(older, m[2] === "d" ? m[1] * DAY : m[1] * 60);
        else if (q.startsWith("\\")) within.push(mask(q.slice(1)));
        else masks.push(mask(q));
      }
      const l = under(path).filter(([p, bytes, days]) => bytes >= least && bytes < most && days * DAY > older && (!masks.length || masks.some((x) => x.test(p.split("\\").at(-1)))) && (!within.length || p.split("\\").slice(0, -1).some((n) => within.some((x) => x.test(n))))).sort((a, b) => b[1] - a[1]);
      return { under: path, query, matching_files: add(l, 4), matching_size_on_disk: add(l, 1), more: l.length > limit, results: l.slice(0, limit).map(([p]) => { const { files: _, kind: __, ...x } = item(p); return x; }) }; // （真的程序也不写 kind 和 files）
    } },
    cleanup_candidates: { run: ({ path = H, limit = 100 }) => {
      const all = [...new Set(FILES.flatMap(([p]) => p.split("\\").map((n, i, l) => [n, l.slice(0, i + 1).join("\\"), l[i - 1]]).filter(([n, , around]) => cleanup[n] ?? cleanup[`${around}\\*`]).map(([, at]) => at)))].map((at) => ({ ...item(at), what: cleanup[at.split("\\").at(-1)] ?? cleanup[`${at.split("\\").at(-2)}\\*`], cleanup: "review" }));
      const c = all.filter((i) => (i.path === path || i.path.startsWith(`${path}\\`)) && i.kind === "dir").sort((a, b) => b.size_on_disk - a.size_on_disk);
      return { under: path, count: c.length, size_on_disk: c.reduce((n, i) => n + i.size_on_disk, 0), more: false, candidates: c.slice(0, limit) };
    } },
  };
  const drive = `${H[0]}:\\`;
  tools.list_drives = { run: () => ({ drives: [...(drive === "C:\\" ? [] : [{ path: "C:\\", label: "系统", total: 500 * GB, free: 100 * GB, used: 400 * GB }]), { path: drive, label: "资料", total, free, used: total - free }] }) };
  tools.list_scans = { run: () => ({ scans: [{ scan_id: "s1", state: "done", roots: [H] }] }) };
  return { tools, HOME: H };
}

/** 平时用的那一块：装着它的盘 1000 GB，还空 380 GB。 */
export const { tools } = diskOf(H, FILES, { older: true });
export const HOME = H;
