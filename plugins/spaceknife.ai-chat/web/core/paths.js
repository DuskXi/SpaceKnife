// Paths in answers that the user can click: those the tools gave in this conversation, wherever they
// stand in the text, and in backticks also whatever looks like a whole path, or is the end of just one
// of them: models write `engine\target` in a table, whatever they are told, and it reads better.

const BOUNDARY = /[\s，。、；：！？）】」』》)\],;!?"'|*<>]/;

/** Whether a text in backticks is a path as SpaceKnife writes them. */
export const looksLikePath = (t) => t.length < 2000 && !/[\n\r]/.test(t) && (/^[A-Za-z]:[\\/]/.test(t) || /^~(?:[\\/]|$)/.test(t) || /^\/[^/\s*][^*]*$/.test(t)) && !/[*?|"]/.test(t);

/** Whether a path of the program's is one of Windows. Elsewhere a `\` is a letter like any other in a
 *  name, and capitals tell two names apart. */
export const onWindows = (path) => /^(?:[A-Za-z]:|\\\\|~\\)/.test(path);

/** The same for `known`, when it can be just `~`: then the other one tells. */
const either = (known, written) => onWindows(known) || (known === "~" && onWindows(written));

/** A path as it is compared, by the rules of the system it is on: Windows doesn't mind which way the
 *  separators lean, nor capitals; one at the end says nothing anywhere. */
export const flat = (path, win = onWindows(path)) => (win ? path.replaceAll("/", "\\").toLowerCase().replace(/(?<=[^\\])\\+$/, "") : path.replace(/(?<=[^/])\/+$/, ""));

/** Whether a path goes back up on its way: it reads like one place and is another. */
export const winding = (path) => /(?:^|[\\/])\.\.?(?:[\\/]|$)/.test(path);

/** Such a path as it really is; null when it leaves what it starts from (`~/..`), or starts nowhere. */
export function straighten(path) {
  const win = onWindows(path);
  const [first, ...rest] = path.split(win ? /[\\/]+/ : /\/+/);
  if (!win && first && first !== "~") return null;
  const out = [];
  for (const x of rest) {
    if (x === "..") {
      if (!out.length && first === "~") return null;
      out.pop();
    } else if (x && x !== ".") out.push(x);
  }
  return `${first}${win ? "\\" : "/"}${out.join(win ? "\\" : "/")}`;
}

/** The last name in a path; the path itself when it has none (a drive, `/`). */
export const nameOf = (path) => (path ?? "").split(onWindows(path ?? "") ? /[\\/]+/ : /\/+/).filter(Boolean).at(-1) || path || "";

/** Whether a path as someone wrote it is the program's `known`. */
export const samePath = (written, known) => flat(written, either(known, written)) === flat(known);

/** Whether a path as someone wrote it lies in the program's folder `known`. */
export function within(written, known) {
  const win = either(known, written);
  const end = win ? "\\" : "/";
  const [inner, outer] = [flat(written, win), flat(known, win)];
  return inner !== outer && inner.startsWith(outer.endsWith(end) ? outer : outer + end);
}

const plain = (p) => (p.length > 3 ? p.replace(onWindows(p) ? /[\\/]+$/ : /\/+$/, "") : p);

export class Paths {
  constructor() {
    /** path → the scan it is in */
    this.scans = new Map();
    this.sorted = null;
    this.ends = null;
  }

  add(path, scan) {
    if (typeof path !== "string" || path.length < 3 || !scan) return;
    this.scans.set(plain(path), scan);
    this.sorted = this.ends = null;
  }

  /** Every `path` in a tool's answer (JSON text), as of the scan it was asked about. */
  take(call, text) {
    const scan = call.args?.scan_id;
    let v;
    try {
      v = JSON.parse(text);
    } catch {
      return;
    }
    const walk = (x, of) => {
      if (Array.isArray(x)) return x.forEach((y) => walk(y, of));
      if (!x || typeof x !== "object") return;
      const mine = typeof x.scan_id === "string" ? x.scan_id : of;
      this.add(x.path, mine);
      if (mine !== scan && Array.isArray(x.roots)) x.roots.forEach((r) => typeof r === "string" && this.add(r, mine));
      Object.values(x).forEach((y) => walk(y, mine));
    };
    walk(v, scan);
  }

  /** The path a text in backticks stands for: itself, or the only known one that ends with it
   *  (`engine\target`); null when it is none, or could be several. */
  resolve = (text) => {
    if (winding(text)) return looksLikePath(text) ? straighten(text) : null;
    if (looksLikePath(text) || this.scans.has(plain(text))) return text;
    if (text.length < 2 || text.length > 500 || /[\n\r*?|"]/.test(text)) return null;
    // its parts, by the rules of the system the known path is on
    const parts = (p, win) => (win ? p.toLowerCase().split(/[\\/]+/) : p.split(/\/+/)).filter((x, i) => x && !(i === 0 && /^(…|\.\.\.|\.)$/.test(x)));
    if (!this.ends) {
      this.ends = new Map();
      for (const p of this.scans.keys()) {
        const win = onWindows(p);
        const all = parts(p, win);
        const k = `${win} ${all.at(-1)}`;
        if (!this.ends.has(k)) this.ends.set(k, []);
        this.ends.get(k).push([p, all]);
      }
    }
    const fit = [true, false].flatMap((win) => {
      const end = parts(text, win);
      return end.length ? (this.ends.get(`${win} ${end.at(-1)}`) ?? []).filter(([, all]) => end.every((x, i) => x === all[all.length - end.length + i])).map(([p]) => p) : [];
    });
    return fit.length === 1 ? fit[0] : null;
  };

  scanOf(path) {
    return this.scans.get(plain(path)) ?? null;
  }

  /** The length of the longest known path that starts at `i` of a text and ends where a path can. */
  at = (text, i) => {
    const c = text[i];
    if (!(c === "~" || c === "/" || text[i + 1] === ":") || (i > 0 && /[\p{L}\p{N}\\/~:.]/u.test(text[i - 1]))) return 0;
    // by their first letters: most places a path could start at are none
    if (!this.sorted) {
      this.sorted = new Map();
      for (const p of [...this.scans.keys()].sort((a, b) => b.length - a.length)) {
        const k = p.slice(0, 3);
        if (!this.sorted.has(k)) this.sorted.set(k, []);
        this.sorted.get(k).push(p);
      }
    }
    for (const p of this.sorted.get(text.slice(i, i + 3)) ?? []) {
      if (!text.startsWith(p, i)) continue;
      const after = text[i + p.length];
      if (after === undefined || BOUNDARY.test(after) || (after === "." && !/[\w]/.test(text[i + p.length + 1] ?? ""))) return p.length;
      if ((after === "/" || (after === "\\" && onWindows(p))) && !/[\p{L}\p{N}._~$-]/u.test(text[i + p.length + 1] ?? "")) return p.length + 1;
    }
    return 0;
  };
}
