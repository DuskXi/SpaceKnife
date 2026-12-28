// Paths in answers that the user can click: those the tools gave in this conversation, wherever they
// stand in the text, and in backticks also whatever looks like a whole path, or is the end of just one
// of them: models write `engine\target` in a table, whatever they are told, and it reads better.

const BOUNDARY = /[\s，。、；：！？）】」』》)\],;!?"'|*<>]/;

/** Whether a text in backticks is a path as SpaceKnife writes them. */
export const looksLikePath = (t) => t.length < 2000 && !/[\n\r]/.test(t) && (/^[A-Za-z]:[\\/]/.test(t) || /^~(?:[\\/]|$)/.test(t) || /^\/[^/\s*][^*]*$/.test(t)) && !/[*?|"]/.test(t);

/** Whether a path as someone wrote it is the program's `known`: Windows doesn't mind which way the
 *  separators lean, nor capitals, nor one at the end. */
export function samePath(written, known) {
  const win = /^[A-Za-z]:|\\/.test(known);
  const f = (p) => (win ? p.replaceAll("/", "\\").toLowerCase() : p).replace(/(?<=[^\\/])[\\/]+$/, "");
  return f(written) === f(known);
}

/** Whether a path as someone wrote it lies in the program's folder `known`. */
export function within(written, known) {
  const win = /^[A-Za-z]:|\\/.test(known);
  const f = (p) => `${(win ? p.replaceAll("/", "\\").toLowerCase() : p).replace(/[\\/]+$/, "")}${win ? "\\" : "/"}`;
  return f(written) !== f(known) && f(written).startsWith(f(known));
}

const plain = (p) => (p.length > 3 ? p.replace(/[\\/]+$/, "") : p);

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
    if (looksLikePath(text)) return text;
    if (text.length < 2 || text.length > 500 || /[\n\r*?|"]/.test(text)) return null;
    const flat = (p) => p.replaceAll("/", "\\").replace(/^(…|\.\.\.|\.)?\\+|\\+$/g, "").toLowerCase();
    const last = (p) => p.slice(p.lastIndexOf("\\") + 1);
    if (!this.ends) {
      this.ends = new Map();
      for (const p of this.scans.keys()) {
        const k = last(flat(p));
        if (!this.ends.has(k)) this.ends.set(k, []);
        this.ends.get(k).push(p);
      }
    }
    const end = flat(text);
    const fit = (this.ends.get(last(end)) ?? []).filter((p) => `\\${flat(p)}`.endsWith(`\\${end}`));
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
      if (/[\\/]/.test(after) && !/[\p{L}\p{N}._~$-]/u.test(text[i + p.length + 1] ?? "")) return p.length + 1;
    }
    return 0;
  };
}
