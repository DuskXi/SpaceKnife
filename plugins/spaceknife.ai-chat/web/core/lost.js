// A path that isn't in the scan. Written another way it often is: with the separators the other way
// round, other capitals, quotes around it, `%USERPROFILE%` for `~`. When just one place answers to it,
// that is meant. A name that is only alike is not guessed at: the model gets the nearest folder that is
// there, and what in it is alike, written as it can be written again.

import { flat, nameOf, onWindows } from "./paths.js";

/** Whether the program says that a path isn't there. */
export const isLost = (e) => /\bis not in (?:this )?scan\b|\bis not a folder\b/i.test(e?.message ?? "");

/** The same place as the program would write it, by the ways there are to write a path. */
export function usual(path, win) {
  let p = path.trim().replace(/^file:\/{2,3}(?=[A-Za-z]:|\/)/i, "").replace(/^["'`“”‘’「」]+|["'`“”‘’「」]+$/g, "").trim();
  p = p.replace(/^(?:%userprofile%|\$\{?home\}?|\$env:userprofile|%homedrive%%homepath%)(?=[\\/]|$)/i, "~");
  if (!win) return p.replace(/(?<=[^/])\/+$/, "");
  p = p.replace(/^\/(?:mnt\/)?([a-z])(?=\/|$)/i, (_, d) => `${d.toUpperCase()}:`).replaceAll("/", "\\").replace(/^\\\\\?\\/, "").replace(/(?<=[^\\])\\+$/, "").replace(/(?<=.)\\{2,}/g, "\\");
  return /^[a-z]:$/i.test(p) ? `${p}\\` : p;
}

/** How alike two names are, 0 to 1: the pairs of letters they share. */
function alike(a, b) {
  const [x, y] = [a.toLowerCase(), b.toLowerCase()];
  if (x === y) return 1;
  if (x && y && (x.startsWith(y) || y.startsWith(x))) return 0.9;
  const pairs = (s) => new Set(Array.from({ length: Math.max(0, s.length - 1) }, (_, i) => s.slice(i, i + 2)));
  const [p, q] = [pairs(x), pairs(y)];
  return p.size + q.size ? (2 * [...p].filter((k) => q.has(k)).length) / (p.size + q.size) : 0;
}

/**
 * Looks for a path that wasn't found.
 * @param ask `(tool, args)` → the program's answer, about the same scan
 * @returns `{ path, kind? }`, the one place it can mean, `kind` when it is no folder; or `{ words, nearest, there }`
 */
export async function lookFor(path, ask) {
  const tops = await ask("list_scans", {}).then((v) => v.scans?.flatMap((s) => s.roots ?? []) ?? [], () => []);
  const top = await ask("describe", { top: 1 }).then((v) => v.path, () => null);
  const roots = top ? [top] : tops;
  const win = roots.some(onWindows) || onWindows(path);
  let wanted = usual(path, win);
  // (capitals don't matter there)
  for (const r of roots) if (win && flat(wanted).startsWith(flat(r))) wanted = r.replace(/\\+$/, "") + wanted.slice(flat(r).length);
  if (/^[A-Za-z]:$/.test(wanted)) wanted += "\\";
  const sep = win ? "\\" : "/";
  const list = (at) => ask("list_children", { path: at, limit: 500 }).then((v) => ({ path: v.folder?.path ?? at, items: v.items ?? [] }), () => null);
  // up to the nearest folder that is there …
  const names = [];
  let at = wanted;
  let here = null;
  for (let i = 0; i < 12; i++) {
    here = await list(at);
    if (here) break;
    const cut = at.lastIndexOf(sep);
    const name = at.slice(cut + 1);
    if (!name || cut < 0) break;
    names.unshift(name);
    const up = at.slice(0, cut);
    at = win && /^[A-Za-z]:$/.test(up) ? `${up}\\` : up || "/";
  }
  // (a folder of the same name somewhere else is another folder)
  if (!here) return { words: `There is no ${JSON.stringify(path)} in this scan${top ? `, nor any folder around it: this is a scan of ${JSON.stringify(top)}` : ""}.`, nearest: top, there: [] };
  // … and down again, as long as just one thing there has that name
  let found = here.path;
  while (names.length) {
    const same = here.items.filter((x) => (x.name ?? nameOf(x.path)) === names[0]);
    const almost = same.length ? same : here.items.filter((x) => (x.name ?? nameOf(x.path)).toLowerCase() === names[0].toLowerCase());
    if (almost.length !== 1) break;
    names.shift();
    found = almost[0].path;
    if (almost[0].kind === "file" || !names.length) break;
    const next = await list(found);
    if (!next) break;
    here = next;
  }
  if (!names.length) {
    // (it is there: a file, where a folder was asked for)
    const kind = here.items.find((x) => x.path === found)?.kind;
    if (kind && kind !== "dir") return { path: found, kind };
    return { path: found };
  }
  const score = (x) => (x.path === "~" ? 0.95 : alike(x.name ?? nameOf(x.path), names[0]));
  const there = here.items.map((x) => [score(x), x]).filter(([n]) => n >= 0.4).sort((a, b) => b[0] - a[0]).slice(0, 5).map(([, x]) => x);
  const some = there.length ? there : here.items.slice(0, 5);
  return {
    words: `There is no ${JSON.stringify(path)} in this scan. The nearest folder there is ${JSON.stringify(here.path)}.`,
    nearest: here.path,
    there: some.map((x) => ({ path: x.path, kind: x.kind, ...(x.path === "~" && { is: OWN }) })),
  };
}

/** Said wherever the user's own folder is listed: its path is all there is to write. */
export const OWN = "the user's own folder; its path is ~";
