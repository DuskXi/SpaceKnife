// Several questions about a whole scan in one call (`survey`, docs/plugins.md, section 5.9): the program goes through its
// data once, where a loop here would ask it for each month or each folder, and wait each time. Programs that don't have it
// yet are asked one by one, as before; both come to the same numbers. The model isn't told of this tool (schema.js).

/** Whether the program can. */
const can = async () => ((await sk.tools.list?.().catch(() => [])) ?? []).some((t) => t.name === "survey");

/** The tables of a survey, all rows of each; null where it can't be had: then the slow way is as good. */
async function survey(ask, args, most = 6) {
  if (!(await can())) return null;
  try {
    let page = await ask("survey", args);
    const out = Object.fromEntries(Object.entries(page.tables).map(([k, t]) => [k, [...t.rows]]));
    for (let i = 1; page.next && i < most; i++) {
      page = await ask("survey", { next: page.next });
      for (const [k, t] of Object.entries(page.tables)) out[k].push(...t.rows);
    }
    return page.next || Object.values(out).some((l) => l.some((r) => r.too_long)) ? null : out;
  } catch (e) {
    if (e?.name === "AbortError" || e?.gone || e?.spent) throw e;
    return null;
  }
}

/** How much was last changed in each month: `YYYY-MM` → `{ size, files }`, "" where that isn't known. */
export async function monthsOf(ask, path, query) {
  const t = await survey(ask, { ...(path && { path }), tables: { months: { group_by: ["month"], measure: query ? { filter: query } : {}, limit: 5000 } } });
  return t && new Map(t.months.map((r) => [r.by?.month ?? "", { size: r.size_on_disk ?? 0, files: r.files ?? 0 }]));
}

/** Everything in a folder that is at least so large, folders and files, with what kind of files it is:
 *  `{ path, dir, size, files, modified, class, unread }`, `unread`: how many folders below it couldn't be read. */
export async function largeIn(ask, path, bytes) {
  const t = await survey(ask, { ...(path && { path }), sets: { large: { kind: "any", min_size: Math.max(1, Math.floor(bytes)) } }, tables: { large: { of: "large", measures: { all: { by_class: true } }, limit: 5000 } } });
  return t && t.large.map((r) => ({ path: r.path, dir: r.kind !== "file", size: r.size_on_disk ?? 0, files: r.files ?? 1, modified: r.modified, unread: r.measures?.all?.unread_folders ?? 0, class: [...(r.measures?.all?.by_class ?? [])].sort((a, b) => b.size_on_disk - a.size_on_disk)[0]?.class }));
}
