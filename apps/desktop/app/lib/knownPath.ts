// A path with the places in it that the program knows (UI-VZ-37): which parts are bracketed, and what
// gives way first where there is no room. Framework free; ui/KnownPath.vue draws it.

import type { KnownPlace, PathMarks } from "@/protocol/generated";

type Place = Pick<KnownPlace, "id" | "kind">;
/** Too general to be pointed out: nearly every path leads through 「安装软件的地方」, a home or the
 * system's folder. They are named where the folder itself is what is looked at. */
export const isGeneral = (p: Place): boolean => p.kind === "software" || p.kind === "system" || p.id === "user-cache";
/** One of the user's own projects (`project`, `cargo-project`, …): he works in them all day and knows
 * what they are, a light in every path would only be in the way. Said like the general ones. */
export const isProject = (p: Pick<KnownPlace, "id">): boolean => /(^|-)project$/.test(p.id);
/** Pointed out in paths. */
export const isLit = (p: Place): boolean => !isGeneral(p) && !isProject(p);

export interface KnownSpan {
  /** the first and the last part in it */
  from: number;
  to: number;
  place: KnownPlace;
}

/** The spans of a path that are pointed out, the outer ones first. Of two that begin at the same
 * part the longer is the outer one. */
export const litSpans = (m: PathMarks | null | undefined): KnownSpan[] => (m?.spans ?? []).filter((s) => isLit(s.place)).map((s) => ({ from: s.from, to: s.to, place: s.place })).sort((a, b) => a.from - b.from || b.to - a.to);

/** What the folder a path leads to is itself, or is a part of: the innermost place that ends with it. */
export function placeAtEnd(m: PathMarks | null | undefined): KnownPlace | null {
  const last = (m?.parts.length ?? 0) - 1;
  const ends = (m?.spans ?? []).filter((s) => s.to === last);
  // the one that starts here before one it is only the inside of
  return ends.sort((a, b) => b.from - a.from)[0]?.place ?? null;
}

// ------------------------------------------------------------------ what is shown

const startOf = (p: Piece): number => (p.kind === "part" ? p.at : p.kind === "dots" ? p.from : p.span.from);
const endOf = (p: Piece): number => (p.kind === "part" ? p.at : p.kind === "dots" ? p.to : p.span.to);

export type Piece = { kind: "part"; at: number } | { kind: "dots"; from: number; to: number } | { kind: "span"; span: KnownSpan; kids: Piece[]; plate: boolean };

/** How many steps `piecesOf` has: at the last one only where one is is left. */
export const CUTS = 7;
/** From this step on the drive is said in short (「C:」). */
export const SHORT_ROOT = 4;

/** The parts of a path, those of a place together. `cut` gives up more and more of it: 1 the parts
 * between the drive, the places and the end; 2 the ones inside a place; 3 a place is only its name;
 * 4 the drive's own name (whoever draws it: SHORT_ROOT); 5 all places but the outermost, which says
 * whose it is; 6 all between the drive and the last piece; 7 all but that. The
 * last part always stays, with 1 also the `keep` parts in front of it: they say more than the first. */
export function piecesOf(count: number, spans: readonly KnownSpan[], cut: number, keep = 0): Piece[] {
  const last = count - 1;
  const build = (from: number, to: number, inside: readonly KnownSpan[]): Piece[] => {
    const out: Piece[] = [];
    for (let at = from; at <= to; at++) {
      const s = inside.find((x) => x.from === at && x.to <= to);
      if (!s) {
        out.push({ kind: "part", at });
        continue;
      }
      out.push({ kind: "span", span: s, kids: build(s.from, s.to, inside.slice(inside.indexOf(s) + 1).filter((x) => x.from >= s.from && x.to <= s.to)), plate: false });
      at = s.to;
    }
    return out;
  };
  /** the parts in between, together where they are more than one or longer than the dots */
  const shorten = (list: Piece[], tail = 0): Piece[] => {
    const out: Piece[] = [];
    list.forEach((p, i) => {
      const prev = out[out.length - 1];
      if (p.kind !== "part" || i === 0 || i >= list.length - 1 - tail) out.push(p);
      else if (prev?.kind === "dots") prev.to = p.at;
      else out.push({ kind: "dots", from: p.at, to: p.at });
    });
    return out;
  };
  const inSpans = (list: Piece[], f: (p: Extract<Piece, { kind: "span" }>) => Piece): Piece[] => list.map((p) => (p.kind === "span" ? f({ ...p, kids: inSpans(p.kids, f) }) : p));
  let list = build(0, last, spans);
  if (cut >= 1) list = shorten(list, cut === 1 ? keep : 0);
  if (cut >= 2) list = inSpans(list, (p) => ({ ...p, kids: shorten(p.kids) }));
  if (cut >= 3) {
    // the name stands for the parts; where one is stays readable
    list = inSpans(list, (p) => ({ ...p, plate: true, kids: p.span.to === last ? p.kids.slice(-1) : [] }));
    list = list.filter((p, i, all) => p.kind !== "dots" || (all[i + 1]?.kind !== "span" && all[i - 1]?.kind !== "span"));
  }
  if (cut >= 5) {
    const outer = list.find((p) => p.kind === "span");
    list = list.filter((p, i) => p.kind !== "span" || p === outer || i === list.length - 1);
  }
  if (cut >= 6 && list.length > 2) list = [list[0]!, { kind: "dots", from: endOf(list[0]!) + 1, to: startOf(list[list.length - 1]!) - 1 }, list[list.length - 1]!];
  if (cut >= 7) list = list.slice(-1);
  return list;
}

// ------------------------------------------------------------------ parts and crumbs

/** The parts of a path, as the backend makes them (PathMarks.parts, sk-core known.rs): the drive, a
 * server with its share, or 「/」 first. */
export function splitPath(path: string): string[] {
  if (path.startsWith("/")) return ["/", ...path.split("/").filter(Boolean)];
  const root = /^(\\\\[^\\/]+[\\/][^\\/]+[\\/]?|[A-Za-z]:[\\/]?)/.exec(path)?.[0] ?? "";
  return [root, ...path.slice(root.length).split(/[\\/]/)].filter(Boolean);
}

/** What stands between two parts: nothing after the root of a POSIX path. */
export const joint = (parts: readonly string[], at: number): string => (parts[at] === "/" ? "" : parts[0] === "/" ? "/" : "\\");

/** The spans of a breadcrumb: its first crumb is the scanned place, which may be some parts deep; the
 * others are a part each. `count`: the crumbs that are folders. */
export function crumbSpans(m: PathMarks | null | undefined, count: number): KnownSpan[] {
  const off = (m?.parts.length ?? 0) - count;
  if (off < 0) return [];
  return litSpans(m)
    .filter((s) => s.to >= off)
    .map((s) => ({ ...s, from: Math.max(0, s.from - off), to: s.to - off }));
}
