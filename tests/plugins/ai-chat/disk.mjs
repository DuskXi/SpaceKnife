// 造出来的一块盘，给图表的测试和截图用：照程序工具的样子回答，数字前后对得上。

const GB = 2 ** 30;
const DAY = 86400;
export const NOW = Date.parse("2026-12-28T12:00:00Z") / 1000;
const H = "D:\\ml";
/** [路径, 大小, 几天前改过, 类别, 几个文件] */
const FILES = [
  ...Array.from({ length: 24 }, (_, i) => [`${H}\\runs\\exp${(i % 6) + 1}\\step-${(i + 1) * 1000}.ckpt`, (2 + (i % 5) * 1.7) * GB, 12 + i * 14, "data", 1]),
  ...Array.from({ length: 5 }, (_, i) => [`${H}\\models\\llm-${["7b", "13b", "34b", "70b", "8b"][i]}\\model.safetensors`, [13, 25, 64, 131, 15][i] * GB, 40 + i * 90, "data", 1]),
  ...["old-py38", "torch21", "work"].map((n, i) => [`${H}\\envs\\${n}\\site-packages.bin`, [9, 14, 11][i] * GB, [900, 420, 15][i], "code", 12000 + i * 4000]),
  [`${H}\\datasets\\images.tar`, 88 * GB, 300, "archive", 1],
  [`${H}\\datasets\\video.mkv`, 41 * GB, 610, "video", 1],
  [`${H}\\notes.txt`, 4096, 2, "doc", 1],
];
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
export const tools = {
  list_children: { run: ({ scan_id, path = H, limit = 100 }) => {
    if (item(path).kind === "file") throw Object.assign(new Error(`${path} is not a folder`), { code: "INVALID_PARAMS" });
    // 以前的那次扫描：少几个检查点，多一个后来删掉的
    const all = children(path).map((i) => (scan_id === "old" ? { ...i, size_on_disk: i.size_on_disk * (i.name === "runs" ? 0.4 : i.name === "envs" ? 1.5 : 1) } : i));
    if (scan_id === "old" && path === H) all.push({ path: `${H}\\trash`, name: "trash", kind: "dir", size_on_disk: 30 * GB, size_on_disk_text: "30.0 GB" });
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
    let older = 0;
    let least = 0;
    for (const q of query.split(";").map((x) => x.trim()).filter(Boolean)) {
      const m = /^m>(\d+)(min|d)$/.exec(q);
      const large = /^>=(\d+)mb$/.exec(q);
      if (large) least = Math.max(least, large[1] * 2 ** 20);
      else if (m) older = Math.max(older, m[2] === "d" ? m[1] * DAY : m[1] * 60);
      else masks.push(mask(q));
    }
    const l = under(path).filter(([p, bytes, days]) => bytes >= least && days * DAY > older && (!masks.length || masks.some((x) => x.test(p.split("\\").at(-1))))).sort((a, b) => b[1] - a[1]);
    return { under: path, query, matching_files: add(l, 4), matching_size_on_disk: add(l, 1), results: l.slice(0, limit).map(([p]) => item(p)) };
  } },
  cleanup_candidates: { run: ({ path = H, limit = 100 }) => {
    const c = children(`${H}\\envs`).filter((i) => i.path.startsWith(path)).map((i) => ({ ...i, what: "Python 虚拟环境", cleanup: "review" }));
    return { under: path, count: c.length, size_on_disk: c.reduce((n, i) => n + i.size_on_disk, 0), more: false, candidates: c.slice(0, limit) };
  } },
};
/** 装着它的盘：1000 GB，还空 380 GB。 */
tools.list_drives = { run: () => ({ drives: [{ path: "C:\\", label: "系统", total: 500 * GB, free: 100 * GB, used: 400 * GB }, { path: "D:\\", label: "资料", total: 1000 * GB, free: 380 * GB, used: 620 * GB }] }) };
tools.list_scans = { run: () => ({ scans: [{ scan_id: "s1", state: "done", roots: [H] }] }) };
export const HOME = H;
