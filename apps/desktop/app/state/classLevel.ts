// 「类别粗细」 (UI-VZ-35): how finely the classes are told apart, one setting for every view (the
// toolbar's slider, the legend's and the class totals' move the same one), the class a view looks at
// alone, and the colours of a view's picture.

import { colorOf, userColor } from "@/lib/classes";
import { familyOf, foldsOf, type PictureColors, ShadeBook } from "@/lib/classShades";
import { CLASS_LEVELS, type ClassLevel, type ClassTree, levelNo, NONE } from "@/lib/classTree";
import { classScheme, themeName } from "@/lib/theme";
import { setViewSettings, updateSettings } from "@/state/actions";
import { type AppState, get, patchView, set, setting } from "@/state/store";
import { type RowShades, shadeRows } from "@/visual/kinds";
import type { VisualFrame } from "@/visual/types";

export const LEVEL_KEY = "appearance.class_level";

export function classLevel(s: AppState = get()): ClassLevel {
  const v = (s.levelAsked ?? setting<string>(s, LEVEL_KEY, "medium")) as ClassLevel;
  return CLASS_LEVELS.includes(v) ? v : "medium";
}

let saving = false;
/** Set at once and saved one after the other, the last one only: what the settings say of an earlier
 * step on the way (they come back after each save) doesn't set the slider back. */
export function setClassLevel(level: ClassLevel): void {
  if (!get().settings || classLevel() === level) return;
  set({ levelAsked: level });
  if (!saving) void save();
}
async function save(): Promise<void> {
  saving = true;
  for (let to = get().levelAsked; to; to = get().levelAsked) {
    await updateSettings({ [LEVEL_KEY]: to });
    if (get().levelAsked === to) set({ levelAsked: null });
  }
  saving = false;
}

/** One finer or coarser; `round`: from the finest back to the coarsest (Shift+C). */
export function stepClassLevel(by: 1 | -1, round = false): void {
  const n = CLASS_LEVELS.length;
  const to = CLASS_LEVELS.indexOf(classLevel()) + by;
  setClassLevel(CLASS_LEVELS[round ? (to + n) % n : Math.max(0, Math.min(n - 1, to))]!);
}

/** Shift+C and 「切换类别粗细」: it is about the colours by class, with others on these come first. */
export function cycleClassLevel(viewId: string, st: { color_mode: string }): void {
  if (st.color_mode === "class") stepClassLevel(1, true);
  else void setViewSettings(viewId, { color_mode: "class" });
}

/** 「只看这一类」 on, or off when it is that class already. */
export function lookOnlyAt(viewId: string, classId: string | null): void {
  const now = get().views[viewId]?.onlyClass ?? null;
  patchView(viewId, { onlyClass: classId === now ? null : classId });
}

// ------------------------------------------------------------------ colours

// what was given a colour in each scan, the scans last looked at first
const books = new Map<string, ShadeBook>();
const KEPT = 8;
function bookOf(scanId: string, tree: ClassTree): ShadeBook {
  let b = books.get(scanId);
  if (!b || b.tree !== tree) b = new ShadeBook(tree);
  books.delete(scanId);
  books.set(scanId, b);
  while (books.size > KEPT) books.delete(books.keys().next().value!);
  return b;
}

/** A class's five hues in the theme on screen, by its id. */
export function huesOf(id: string, s: AppState = get()): readonly string[] {
  return coloursOf(familyOf, id, s);
}
/** The five its folded folders have in 「一类一色」. */
const foldsOfClass = (id: string, s: AppState): readonly string[] => coloursOf(foldsOf, id, s);
function coloursOf(make: typeof familyOf, id: string, s: AppState): readonly string[] {
  const c = s.vocab?.classes.find((x) => x.id === id) ?? { id, color: "", color_light: "" };
  return make(id, colorOf(c), !!userColor(c));
}

const made = new WeakMap<VisualFrame, Map<string, RowShades>>();

/** The colours of a view's picture at the class level on the screen; null where the classes' own
 * ten apply: at 「粗」 (but for 「一类一色」), in another colour mode, in a comparison, before the tree
 * is known. */
export function shadesFor(viewId: string, f: VisualFrame, s: AppState = get()): RowShades | null {
  const view = s.views[viewId];
  const tree = s.classTree;
  if (!view || !tree || !f.kinds || f.delta || view.state.color_mode !== "class") return null;
  // the frame was numbered by another tree: the new one is on its way (state/actions.ts)
  if (f.info.class_tree !== tree.version) return null;
  const only = view.onlyClass ? tree.index(view.onlyClass, 1) : NONE;
  const no = levelNo(classLevel(s));
  const scheme = classScheme();
  const one = scheme !== "several";
  if (no === 1 && only === NONE && !one) return null;
  const level = no === 1 && only !== NONE ? 2 : no;
  const classes = s.vocab?.classes ?? [];
  const theme = themeName();
  const key = [scheme, theme, level, only, tree.version, ...classes.map((c) => userColor(c, theme))].join(" ");
  let all = made.get(f);
  if (!all) made.set(f, (all = new Map()));
  let out = all.get(key);
  if (!out) {
    const kept = (of: (id: string, s: AppState) => readonly string[]) => {
      const had = new Map<number, readonly string[]>();
      return (top: number): readonly string[] => had.get(top) ?? (had.set(top, of(tree.at(top)?.id ?? "other", s)), had.get(top)!);
    };
    const folds = one ? kept(foldsOfClass) : undefined;
    all.set(key, (out = shadeRows(f, f.kinds, { tree, book: bookOf(view.state.scan_id, tree), level, only, family: kept(huesOf), folds })));
  }
  return out;
}

const besides = new Map<string, { of: readonly unknown[]; colors: PictureColors }>();
/** The colours of a view's picture for whatever stands beside it: the legend, the class totals, what
 * is in a folder, the largest files. The same thing has one colour everywhere, so nothing beside the
 * picture works out one of its own. The same object as long as the colours are the same. */
export function colorsOf(viewId: string, s: AppState = get()): PictureColors {
  const f = s.views[viewId]?.frame;
  const shades = f ? shadesFor(viewId, f, s) : null;
  const tree = s.classTree;
  const of = [shades, tree, s.vocab, themeName(), classScheme()];
  const had = besides.get(viewId);
  if (had?.of.every((x, i) => x === of[i])) return had.colors;
  const hues = (id: string) => huesOf(id, s);
  const colors: PictureColors = {
    tree,
    plain: !shades || shades.level === 1,
    hues,
    hex: (n) => shades?.hex(n) ?? hues(tree?.at(tree.up(n, 1))?.id ?? "other")[0]!,
    top: (id) => (shades && shades.tree.index(id, 1) !== NONE ? shades.hex(shades.tree.index(id, 1)) : hues(id)[0]!),
  };
  besides.delete(viewId);
  besides.set(viewId, { of, colors });
  if (besides.size > KEPT) besides.delete(besides.keys().next().value!);
  return colors;
}

/** For tests: nothing was given a colour yet. */
export const forgetColors = (): void => books.clear();
