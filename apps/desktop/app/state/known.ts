// The places the program knows (docs/class-tree-and-places.md, section 3) in a view's picture: which
// folders are lit (visual/known.ts). What a frame knows comes with it; what is known of a path comes
// with the path (lib/knownPath.ts).

import { t } from "@/lib/i18n";
import { isGeneral, isProject } from "@/lib/knownPath";
import { FONT_MONO, FONT_UI } from "@/lib/fonts";
import { fmtSize } from "@/lib/format";
import { type AppState, get, setting } from "@/state/store";
import { KNOWN_MARKS, type KnownMark, type KnownRows, type KnownSpot, pickKnown } from "@/visual/known";
import type { VisualFrame } from "@/visual/types";

export const KNOWN_KEY = "appearance.known_places";
export const showsKnown = (s: AppState = get()): boolean => setting(s, KNOWN_KEY, true);

/** How they are marked in the picture: with the light, a short bar (unless another is chosen), or
 * their name alone. */
export const MARK_KEY = "appearance.known_mark";
const USUAL: KnownMark = "bar";
export function knownMark(s: AppState = get()): KnownMark {
  const v = setting<string>(s, MARK_KEY, USUAL);
  return KNOWN_MARKS.find((m) => m === v) ?? USUAL;
}

const made = new WeakMap<VisualFrame, { fontScale: number; mark: KnownMark; rows: KnownRows }>();
/** What was lit in a view's last picture: what is new in this one lights up, and what is nearly as
 * large as before stays lit. */
const before = new Map<string, { generation: number; lit: Set<string> }>();

/** A text's width in its font size, as the label layer will write it. */
const widths = new Map<string, number>();
let pen: CanvasRenderingContext2D | null | undefined;
function ems(text: string, mono: boolean): number {
  const key = `${mono ? 1 : 0}${text}`;
  let w = widths.get(key);
  if (w === undefined) {
    pen ??= typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
    if (pen) pen.font = `${mono ? 400 : 600} 100px ${mono ? FONT_MONO : FONT_UI}`;
    w = pen ? pen.measureText(text).width / 100 : 0.62 * text.length;
    if (widths.size > 4000) widths.clear();
    widths.set(key, w);
  }
  return w;
}

/** The lit folders of a view's picture; null: none. */
export function knownFor(viewId: string, f: VisualFrame, s: AppState = get()): KnownRows | null {
  if (!f.places || f.delta || !showsKnown(s)) return null;
  const fontScale = setting(s, "treemap.font_scale", 100) / 100;
  const mark = knownMark(s);
  const had = made.get(f);
  if (had?.fontScale === fontScale && had.mark === mark) return had.rows.size ? had.rows : null;
  const spots = new Map<number, KnownSpot>();
  for (let i = 0; i < f.count; i++) {
    const p = f.places.of[i] ? f.info.known[f.places.of[i]! - 1] : undefined;
    if (!p || p.sure !== "known" || isGeneral(p)) continue;
    spots.set(i, { place: `${p.id} ${p.first}`, id: p.id, kind: p.kind, name: p.name, part: f.places.part[i]! & 1 ? "whole" : "link", project: isProject(p) });
  }
  const last = before.get(viewId);
  // (another numbering: the places' nodes are other ones, nothing can be said to be new)
  const same = !last || last.generation === f.info.generation;
  const { rows, lit } = pickKnown(f, spots, { fontScale, mark, was: (same && last?.lit) || new Set(), several: (name, projects) => (projects ? t("放项目的文件夹") : t("好几处：{name}", { name })), size: (b) => fmtSize(b), ems });
  if (!same) for (const k of rows.values()) k.fresh = false;
  before.delete(viewId);
  before.set(viewId, { generation: f.info.generation, lit });
  if (before.size > 32) before.delete(before.keys().next().value!); // views long closed
  made.set(f, { fontScale, mark, rows });
  return rows.size ? rows : null;
}
