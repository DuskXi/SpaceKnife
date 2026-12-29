// 一个个文件列得出来的随机假盘：照定义（文件的集合）算一遍，拿来对算式和瀑布图。

const GB = 2 ** 30;
export const D = "D:\\r";
const DIRS = ["", "a", "a\\b", "a\\b\\c", "a\\e", "d", "d\\e"];
export const FILTERS = ["*.iso", "*.log", "x*", ">1500mb", "*.iso;>1000mb"];
export const sum = (l) => [...l].reduce((n, f) => n + f.bytes, 0);
const none = new Set();
const [or, less, and] = [(a, b) => new Set([...a, ...b]), (a, b) => new Set([...a].filter((x) => !b.has(x))), (a, b) => new Set([...a].filter((x) => b.has(x)))];
/** R 在里面的，N 减掉而本来不在的，O 拿出来过的（不能再拿一次）。 */
export const plus = (a, b) => {
  const R = or(less(a.R, b.N), less(b.R, a.N));
  return { R, N: or(less(a.N, b.R), less(less(b.N, a.R), a.O)), O: less(or(or(a.O, b.O), or(and(a.R, b.N), and(b.R, a.N))), R) };
};
export const minus = (a, b) => plus(a, { R: b.N, N: b.R, O: none });
export const worth = (x) => sum(x.R) - sum(x.N);

export function randomly(seed) {
  let s = seed;
  const next = () => {
    s = (s + 0x6d2b79f5) | 0;
    let x = Math.imul(s ^ (s >>> 15), 1 | s);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 2 ** 32;
  };
  const rand = (n) => Math.floor(next() * n);
  return { rand, pick: (l) => l[rand(l.length)] };
}

/** `many`: 文件多到过滤式列不全。`leaf()`：随便一处 `{ at, query?, is }`。 */
export function filesDisk({ rand, pick }, many) {
  const all = Array.from({ length: many ? 2200 + rand(1500) : 60 + rand(80) }, (_, i) => ({ path: [D, pick(DIRS), `${pick(["x", "y", "z"])}${i}.${pick(["iso", "log", "bin"])}`].filter(Boolean).join("\\"), bytes: (1 + rand(3000)) * 2 ** 20 }));
  const inside = (f, at) => at === D || f.path.startsWith(`${at}\\`);
  const fits = (f, q) => {
    const l = q.split(";");
    const masks = l.filter((x) => !/^[<>]/.test(x));
    const [name, mb] = [f.path.split("\\").at(-1), f.bytes / 2 ** 20];
    return (!masks.length || masks.some((m) => new RegExp(`^${m.replaceAll(".", "\\.").replaceAll("*", ".*")}$`).test(name))) && l.filter((x) => /^[<>]/.test(x)).every((x) => (x[0] === ">" ? mb > parseInt(x.slice(1)) : mb < parseInt(x.slice(1))));
  };
  const under = (at) => all.filter((f) => inside(f, at));
  const tools = {
    describe: ({ path = D }) => {
      const l = under(path);
      if (!l.length) throw Object.assign(new Error(`${path} is not in scan s1`), { code: "NOT_FOUND" });
      return { path, kind: "dir", files: l.length, size_on_disk: sum(l) };
    },
    find: ({ path = D, query, limit }) => {
      const l = under(path).filter((f) => fits(f, query)).sort((a, b) => b.bytes - a.bytes);
      return { under: path, query, matching_files: l.length, matching_size_on_disk: sum(l), more: l.length > limit, results: l.slice(0, limit).map((f) => ({ path: f.path, size_on_disk: f.bytes })) };
    },
    cleanup_candidates: ({ path = D }) => {
      const l = [`${D}\\a\\b`, `${D}\\d\\e`].filter((p) => (p === path || path === D || p.startsWith(`${path}\\`)) && under(p).length);
      return { under: path, count: l.length, size_on_disk: l.reduce((n, p) => n + sum(under(p)), 0), candidates: l.map((p) => ({ path: p, size_on_disk: sum(under(p)), what: "缓存" })) };
    },
    list_scans: () => ({ scans: [{ scan_id: "s1", state: "done", roots: [D], finished_at: "2026-12-01T10:00:00Z" }] }),
  };
  const leaf = () => {
    const at = [D, pick(DIRS)].filter(Boolean).join("\\");
    const query = rand(3) ? null : pick(FILTERS);
    return { at, query, is: { R: new Set(under(at).filter((f) => !query || fits(f, query))), N: none, O: none } };
  };
  return { all, under, fits, tools, leaf, candidates: () => tools.cleanup_candidates({}).candidates.map((c) => c.path) };
}
export { GB, none };
