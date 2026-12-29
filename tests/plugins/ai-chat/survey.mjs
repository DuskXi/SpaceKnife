// 会答 `survey` 的假盘（docs/plugins.md 第 5.9 节）：只会插件自己要问的两种，按月分组和一次拿到所有够大的。

const flat = (p) => p.toLowerCase();
const CLASS = (kinds) => kinds.map(({ class: k, size_on_disk, files }) => ({ class: k, size_on_disk, files }));

/** `page`：一页几行，还有就带 `next`。 */
export function surveying(d, { page = 40 } = {}) {
  const root = d.HOME ?? d.tools.describe.run({}).path;
  const paths = (path) => {
    const l = d.tools.find.run({ path, query: "*", limit: 1e6 }).results.map((x) => x.path);
    return [...new Set(l.flatMap((p) => p.split("\\").map((_, i, all) => all.slice(0, i + 1).join("\\")).filter((x) => flat(x).startsWith(flat(path)) && x.length >= path.length)))];
  };
  const asked = [];
  const answer = (rows, name, at) => ({ tables: { [name]: { total: rows.length, rows: rows.slice(at, at + page) } }, ...(rows.length > at + page && { next: `${asked.length - 1}:${at + page}` }) });
  const kept = [];
  const survey = { run: ({ next, path = root, sets, tables }) => {
    if (next) {
      const [i, at] = next.split(":").map(Number);
      const [name, rows] = kept[i];
      const said = answer(rows, name, at);
      return said.next ? { ...said, next: `${i}:${at + page}` } : said;
    }
    const [name] = Object.keys(tables);
    let rows;
    if (tables.months) {
      const by = new Map();
      const q = tables.months.measure?.filter ?? "*";
      for (const x of d.tools.find.run({ path, query: q, limit: 1e6 }).results) {
        const at = new Date(x.modified);
        const month = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}`;
        const files = d.tools.describe.run({ path: x.path }).files;
        const was = by.get(month) ?? { by: { month }, size_on_disk: 0, files: 0 };
        by.set(month, { ...was, size_on_disk: was.size_on_disk + x.size_on_disk, files: was.files + files });
      }
      rows = [...by.values()];
    } else rows = paths(path).map((p) => d.tools.describe.run({ path: p })).filter((x) => x.size_on_disk >= sets.large.min_size).sort((a, b) => b.size_on_disk - a.size_on_disk).map((x) => ({ path: x.path, kind: x.kind === "file" ? "file" : "folder", size_on_disk: x.size_on_disk, files: x.files, modified: x.modified, measures: { all: { by_class: x.kind === "file" ? [{ class: x.class, size_on_disk: x.size_on_disk, files: 1 }] : CLASS(x.by_class) } } }));
    asked.push(name);
    kept.push([name, rows]);
    return answer(rows, name, 0);
  } };
  return { ...d, tools: { ...d.tools, survey } };
}
