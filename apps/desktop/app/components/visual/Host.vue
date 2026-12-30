<!-- The view host of one view (visual/Host.tsx): GL shapes, labels and the breathing outline on three
     canvases, one WebGL2 context, the pointer, the viewport, the draw loops and what is drawn over
     any visualization (overlays.ts). The frame's wire layout picks the component (registry.ts): a
     zoom animates inside a component, a switch of visualization cross-fades two of them.

     Nothing the draw loops touch is reactive: the frames, the component instances and the overlay
     marks live in one plain object (`st`); the store's reads only trigger the watchers that hand them
     over. -->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";

import { tokens } from "@design/tokens";

import { useQuoting } from "@/components/visual/quoting";
import LookMarks, { type LookBox } from "@/components/visual/LookMarks.vue";
import MarkNote, { type NoteAbout } from "@/components/visual/MarkNote.vue";
import MarkTags from "@/components/visual/MarkTags.vue";
import NoPicture from "@/components/visual/NoPicture.vue";
import { useDevicePixelRatio, useReducedMotion } from "@/composables/useMedia";
import { classColors } from "@/lib/classes";
import { diffTiers, maxChange } from "@/lib/diff";
import { fmtDelta, fmtInt, fmtSize } from "@/lib/format";
import { t } from "@/lib/i18n";
import { FONT_UI } from "@/lib/fonts";
import { accentHex, onAccentHex, palette } from "@/lib/theme";
import { setViewSettings, viewCall } from "@/state/actions";
import { shadesFor } from "@/state/classLevel";
import { knownFor } from "@/state/known";
import { type Hint, patchView, setting, useApp } from "@/state/store";
import { lost } from "@/state/pointed";
import { underPointer } from "@/state/under";
import { type ColorMode, rgba } from "@/treemap/paint";
import { acquireGl, type GlContext, GlError, type Trouble, watchContext } from "@/visual/glContext";
import { pointerBox, scaled } from "@/visual/hit";
import { rowTitle } from "@/visual/rowTitle";
import { type HostHandle, hosts } from "@/visual/hosts";
import { Kind } from "@/visual/frame";
import { hitOfKey, HoverLight, hoverTarget } from "@/visual/hover";
import { HoverView, NO_HOVER } from "@/visual/hoverLook";
import { cornerOf, said, shorten, type Unsaid, withinOf } from "@/visual/inside";
import type { Shapes } from "@/visual/lit";
import { type Made, Marking } from "@/visual/marking";
import { MarkLayer } from "@/visual/markLayer";
import { bandColor, tintsOf } from "@/visual/markPaint";
import { carryRows, type MarkPick, type MarkSet, markSet } from "@/visual/marks";
import {
  type Breath,
  breathingRows,
  drawBreath,
  drawFlash,
  drawTrail,
  drawTrash,
  type Flash,
  flashOf,
  type TrailMark,
  trailMark,
  type TrashMark,
  trashMarks,
  type TrashMode,
  trashMoves,
} from "@/visual/overlays";
import { ENTER_MS, entering } from "@/visual/known";
import { RECOLOR_MS } from "@/visual/recolor";
import { componentFor } from "@/visual/registry";
import { breathGap, FPS_GAP, FrameLoop, frameGap, type Pace, type TransitionKind, transitionFor } from "@/visual/scheduler";
import { type DrawPass, HIT_NONE, HIT_ROOT, type Hit, type HoverInfo, type PaintSettings, type VisualComponent, type VisualContext, type VisualFrame, type VisualInstance } from "@/visual/types";

const props = defineProps<{ viewId: string }>();
const emit = defineEmits<{
  hover: [hover: HoverInfo | null];
  /** a row (or HIT_ROOT) was right-clicked; it is selected first */
  menu: [row: Hit, frame: VisualFrame, ev: MouseEvent];
}>();

/** One component instance and the frame it shows. */
interface Slot {
  component: VisualComponent;
  instance: VisualInstance;
  frame: VisualFrame;
}

interface Transition {
  kind: TransitionKind;
  /** "in": the row of the old frame that grows; "out": the row of the new frame it shrinks from */
  row: number;
  start: number;
  duration: number;
}

interface HostState {
  glc: GlContext | null;
  ctx: VisualContext | null;
  cur: Slot | null;
  /** the picture going away while a transition runs */
  old: Slot | null;
  anim: Transition | null;
  /** what cur was painted with (repainted after a lost context) */
  settings: PaintSettings | null;
  /** the row lit as hovered: worked out again for every picture by syncHover (visual/hover.ts) */
  light: HoverLight;
  /** what shows that row: small elements over the picture */
  hoverView: HoverView | null;
  /** where the pointer is over the picture (client px), null once it left */
  pointer: { x: number; y: number } | null;
  lastZoomKey: number | null;
  flash: Flash | null;
  trail: TrailMark[];
  breath: Breath[];
  /** what a plugin marked, and what is lit lightly over it */
  marking: Marking | null;
  /** the last pictures of other numberings of the tree, the latest first: an answer about one of them
   * may still come */
  before: VisualFrame[];
  /** the labels are about to be drawn anyway */
  quiet: boolean;
  /** what lies in a recycle bin (「回收站特效」) */
  trash: TrashMark[];
  /** when the picture took other colours of the class level, which it fades to; null: it is there */
  recolor: number | null;
  /** when the known places that are new in the picture lit up; null: they have settled */
  lightUp: number | null;
}

/** The badge on a recycle bin: what emptying it frees (macOS calls it the Trash). */
const binLabel = (bytes: number) =>
  window.sk.platform === "darwin" ? t("废纸篓 · 清空可释放 {size}", { size: fmtSize(bytes) }) : t("回收站 · 清空可释放 {size}", { size: fmtSize(bytes) });

/** The picture's ground in the theme on screen: what the GL canvas is cleared to. */
function ground(): readonly [number, number, number] {
  const [r, g, b] = rgba(palette().treemap.ground);
  return [r, g, b];
}
const ZOOM_MS = 250;
const SWAP_MS = tokens.motion.duration.swap;
const easeOut = (x: number) => 1 - (1 - x) ** 3;

function fit(canvas: HTMLCanvasElement, w: number, h: number): void {
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
}

const host = ref<HTMLDivElement | null>(null);
const glCanvas = ref<HTMLCanvasElement | null>(null);
/** the marks that are on the screen and what is said of them (MarkNote.vue) */
const noted = shallowRef<NoteAbout | null>(null);
const note = ref<InstanceType<typeof MarkNote> | null>(null);
const textCanvas = ref<HTMLCanvasElement | null>(null);
const markCanvas = ref<HTMLCanvasElement | null>(null);
const hoverUnder = ref<HTMLDivElement | null>(null);
const hoverOver = ref<HTMLDivElement | null>(null);
const veilFull = ref<HTMLDivElement | null>(null);
const veilLight = ref<HTMLDivElement | null>(null);
/** what is written on the marks that are on the screen */
const tagged = shallowRef<{ full: MarkSet | null; light: MarkSet | null }>({ full: null, light: null });
const fullTags = ref<InstanceType<typeof MarkTags> | null>(null);
const lightTags = ref<InstanceType<typeof MarkTags> | null>(null);
const breathCanvas = ref<HTMLCanvasElement | null>(null);
// plain, never reactive: read and written every display frame
const st: HostState = {
  glc: null,
  ctx: null,
  cur: null,
  old: null,
  anim: null,
  settings: null,
  light: new HoverLight(),
  hoverView: null,
  pointer: null,
  lastZoomKey: null,
  flash: null,
  trail: [],
  breath: [],
  marking: null,
  before: [],
  quiet: false,
  trash: [],
  recolor: null,
  lightUp: null,
};

const view = useApp((s) => s.views[props.viewId]);
const vocab = useApp((s) => s.vocab);
// 「主题」 (UI-W7-31 ①): the class colours and everything painted follow the theme on screen
const theme = useApp((s) => s.theme);
const classIds = computed(() => vocab.value?.classes.map((c) => c.id) ?? []);
const colors = computed(() => {
  void theme.value;
  return classColors(vocab.value);
});
const scanning = useApp((s) => {
  const v = s.views[props.viewId];
  const sc = v ? s.scans[v.state.scan_id] : undefined;
  return sc?.state === "scanning" || sc?.state === "queued";
});
// W7: 减少动画, 缩放动画时长, 光晕层数, 悬停高亮, 选中投影; unitEpoch redraws size labels
const reduced = useReducedMotion(useApp((s) => setting<string>(s, "appearance.reduce_motion", "system")));
const zoomMs = useApp((s) => setting(s, "treemap.zoom_ms", ZOOM_MS));
const haloLevels = useApp((s) => setting(s, "appearance.halo_levels", 3));
const hoverHighlight = useApp((s) => setting(s, "appearance.hover_highlight", true));
const selectionShadow = useApp((s) => setting(s, "appearance.selection_shadow", true));
const unitEpoch = useApp((s) => s.unitEpoch);
const fontScale = useApp((s) => setting(s, "treemap.font_scale", 100) / 100);
const levelContrast = useApp((s) => setting(s, "appearance.level_contrast", 10) / 10);
const borderContrast = useApp((s) => setting(s, "appearance.border_contrast", 10) / 10);
const trailOn = useApp((s) => setting(s, "appearance.mouse_trail", false));
const trashMode = useApp((s) => setting<string>(s, "appearance.trash_effect", "animated") as TrashMode);
const fpsGap = useApp((s) => FPS_GAP[setting<string>(s, "treemap.fps", "display")] ?? 0);
const dynaSmooth = useApp((s) => setting(s, "treemap.dynasmooth", true));
const dpr = useDevicePixelRatio();

/** What the draw loops read from the latest settings (computed reads: cached, cheap per frame). */
const live = () => ({ pace: { fpsGap: fpsGap.value, dynaSmooth: dynaSmooth.value } as Pace, reduced: reduced.value, trashMode: trashMode.value });

/** What a plugin marked, or what is lit lightly, in this picture; in one that is on its way:
 * nothing. What isn't drawn here (zoomed past, too small) is left
 * out, the others keep their numbers.
 *
 * Both are of a numbering of the tree. A file change may number it anew, and a folder that is read
 * again has new numbers in it without that: then what is on the screen stays till it is known what it
 * is now. An answer that comes late, for the numbering before, is still worth it: it is drawn where
 * that picture had it. What is pointed at stays so for a second (`held`), what a plugin marked for as
 * long as it takes: it is places, and state/pointed.ts finds them again. */
function marksOf(light: boolean, now: MarkSet | null, out: Shapes): Made {
  const cur = st.cur;
  if (!cur || !st.settings || st.anim || trouble.value) return { set: null };
  const f = cur.frame;
  const shown = now && alike(frameOf.get(now)!, f) ? now : null;
  const pictureOf = (generation: number) => (generation === f.info.generation ? f : st.before.find((x) => x.info.generation === generation && alike(x, f)));
  const make = (of: VisualFrame, pick: MarkPick, who: object) => {
    const set = made(of, pick, now, out);
    if (set) madeFor.set(set, who);
    return set;
  };
  if (!light) {
    const m = view.value?.marks;
    if (!m) return { set: null };
    const mine = shown && madeFor.get(shown) === m.places ? shown : null;
    const of = pictureOf(m.generation);
    if (!of || (mine && lost(of, m))) return { set: carried(mine, f) };
    const set = make(of, { rows: m.nodes.map((k) => (k < 0 ? HIT_NONE : hitOfKey(of, k))), light }, m.places);
    return { set: carried(set ?? (of === f ? null : mine), f) };
  }
  const h = view.value?.hint;
  if (!h) return { set: null };
  const of = pictureOf(h.generation);
  let set: MarkSet | null = null;
  let after: MarkSet | null = null;
  if (of) {
    set = make(of, hinted(of, h), h);
    const found = [...h.nodes, ...(h.inside ?? []).map((x) => (typeof x === "number" ? x : x.node))].filter((k) => hitOfKey(of, k) !== HIT_NONE).length;
    if (set) foundOf.set(set, found);
    // less of it than when it was drawn
    const less = of === f && shown && madeFor.get(shown) === h && found < (foundOf.get(shown) ?? 0);
    if (less) [set, after] = [shown, set];
    else if (of === f || !set) return { set };
  } else set = shown;
  return set ? { set: carried(set, f), held: h, after } : { set };
}
/** Marks of another picture, where that had them; the labels go by the rows of this one. */
function carried(set: MarkSet | null, f: VisualFrame): MarkSet | null {
  const was = set && frameOf.get(set)!;
  if (!set || !was || was === f) return set;
  const here: MarkSet = { ...set, how: carryRows(st.cur!.component.geometry, was, set.how, f) };
  frameOf.set(here, f);
  const who = madeFor.get(set);
  if (who) madeFor.set(here, who);
  foundOf.set(here, foundOf.get(set) ?? 0);
  return here;
}
/** What each was made for, a hint or the places of a plugin's marks: they are still there for a moment
 * when it is over. */
const madeFor = new WeakMap<MarkSet, object>();
/** How many of the nodes it is for were there. */
const foundOf = new WeakMap<MarkSet, number>();
function made(f: VisualFrame, pick: MarkPick, now: MarkSet | null, out: Shapes): MarkSet | null {
  const px = f.info.dpr;
  const ink = { accent: rgba(accentHex()), ink: rgba(onAccentHex()), tintOf: tintsOf(f, st.settings!, pick.light ? bandColor(view.value?.hint?.color) : undefined), measure: measure(px) };
  const set = markSet(st.cur!.component.geometry, f, pick, px, ink, now?.tier ?? null, out);
  if (!set.shapes.count) return null;
  frameOf.set(set, f);
  return set;
}
/** The picture the marks' rows are of. */
const frameOf = new WeakMap<MarkSet, VisualFrame>();
/** One picture in place of the other: the same view of the same size, only things in it changed. */
const alike = (a: VisualFrame, b: VisualFrame): boolean => a.layout === b.layout && a.info.width === b.info.width && a.info.height === b.info.height && a.info.dpr === b.info.dpr && rootOf(a) === rootOf(b);
const rootOf = (f: VisualFrame): string => f.info.breadcrumb.map((c) => c.label).join("/");
/** Other marks are on the screen: what is said of them goes with them. */
function marksShown(full: MarkSet | null, light: MarkSet | null): void {
  const cur = st.cur;
  const m = view.value?.marks;
  tagged.value = { full, light };
  if (!cur) return;
  const { frame: f, component } = cur;
  if (full && m) noted.value = { said: m, set: full, w: f.info.width, h: f.info.height, drawn: f.layout === "drawlist.v1" ? undefined : (p) => component.geometry.hitTest(f, p.x, p.y) !== HIT_NONE };
  else if (!full) noted.value = null;
}

/** Marks that were asked for and aren't in this picture: the line above it says it. */
function unnoted(): void {
  if (view.value?.marks && view.value.noted !== false && !st.anim && !tagged.value.full) patchView(props.viewId, { noted: false });
}

/** Where a plugin is looking, in this picture. */
const looks = shallowRef<LookBox[]>([]);
const LOOKS = 8;
function relook(): void {
  const [cur, l] = [st.cur, view.value?.looked];
  // the user's own pointing comes first, and what they point at in a list
  if (!cur || !l || st.anim || view.value?.hint || l.generation !== cur.frame.info.generation) {
    if (looks.value.length) looks.value = [];
    return;
  }
  const { frame: f, component } = cur;
  const g = component.geometry;
  const px = f.info.dpr;
  const out: LookBox[] = [];
  for (const { key, inside } of l.blocks) {
    const hit = hitOfKey(f, key);
    const b = hit === HIT_NONE || hit === HIT_ROOT ? null : g.bounds(f, hit);
    if (!b || out.length >= LOOKS) continue;
    let path: Path2D | null = null;
    if (f.layout === "polar.v1") g.path(f, hit, px, (path = new Path2D()));
    const room = b.w >= 150 * px && b.h >= 56 * px;
    const text = !room ? "" : inside ? t("{name} 正在看里面的 {what}", { name: l.by, what: inside }) : t("{name} 正在看", { name: l.by });
    out.push({ key, x: b.x / px, y: b.y / px, w: b.w / px, h: b.h / px, dpr: px, path, text });
  }
  looks.value = out;
}
watch([() => view.value?.looked, () => view.value?.hint], relook);

/** Asks for the marks again. */
function remark(): void {
  relook();
  st.marking?.ask();
  loops.marks.run();
  unnoted();
}

function hinted(f: VisualFrame, h: Hint): MarkPick {
  const special = h.special === "free" ? Kind.FREE : h.special === "unknown" ? Kind.UNKNOWN : -1;
  const rows = h.nodes.map((k) => hitOfKey(f, k));
  for (let i = 0; special >= 0 && i < f.count; i++) if (f.kind[i] === special) rows.push(i);
  return { rows, light: true, inside: withinOf(h.inside) };
}

/** The width of the words in a block. */
const measure = (dpr: number) => (text: string) => {
  const ctx = textCanvas.value?.getContext("2d");
  if (!ctx) return Infinity;
  ctx.font = `500 ${11 * dpr}px ${FONT_UI}`;
  return ctx.measureText(text).width;
};
/** Of what is in blocks: what had no room there. */
const words = computed(() => (tagged.value.light && madeFor.get(tagged.value.light) === view.value?.hint ? tagged.value.light : null));
const unsaid = computed(() => words.value?.left ?? []);
const UNSAID = 3;
/** 「ml-lab 里面：events.jsonl · 9.7 GB」, in the width of the corner. */
const unsaidLine = ({ at, what }: Unsaid): string => {
  const wide = measure(1);
  const name = shorten(at, 120, wide) ?? at.slice(0, 12);
  return said(shorten(what, 280, wide) ?? what, name);
};
const corner = ref<HTMLDivElement | null>(null);

/** Who points at what is lit: said by the program, in a corner. */
const pointing = computed(() => view.value?.hint?.says ?? "");

// not over what it is about
watch(
  [pointing, tagged],
  () => {
    const [el, f] = [corner.value, st.cur?.frame];
    if (!el || !f) return;
    const px = f.info.dpr;
    const { right, up } = cornerOf(words.value?.boxes ?? [], f.info.width, f.info.height, (el.offsetWidth + 16) * px, (el.offsetHeight + 16) * px);
    Object.assign(el.style, { left: right ? "auto" : "8px", right: right ? "8px" : "auto", bottom: `${8 + up / px}px` });
  },
  { flush: "post" },
);

// what is written on them, and only now there: as visible as the marks are
let levels: readonly [number, number] = [0, 0];
function fadeTags(): void {
  note.value?.fade(levels[0]);
  fullTags.value?.fade(levels[0]);
  lightTags.value?.fade(levels[1]);
}
watch([note, fullTags, lightTags], fadeTags, { flush: "post" });

// ---------------------------------------------------------------- draw loops

// the shapes and labels, then the trail and the change flashes over them
function drawMain(now: number): boolean {
  const { glc, cur } = st;
  const canvas = glCanvas.value;
  const tc = textCanvas.value;
  if (!glc || !cur || !canvas || !tc) return false;
  if (glc.lost) return lookAtContext?.(), false; // (drawn when it is back)
  const W = cur.frame.info.width;
  const H = cur.frame.info.height;
  fit(canvas, W, H);
  fit(tc, W, H);
  clearLabels(tc);
  glc.begin(W, H, ground());
  const a = st.anim;
  if (a && st.old) {
    const k = Math.min(1, (now - a.start) / a.duration);
    const e = easeOut(k);
    if (a.kind === "swap") {
      st.old.instance.draw({ now, alpha: 1 - k, zoom: null });
      cur.instance.draw({ now, alpha: k, zoom: null });
    } else if (a.kind === "in") {
      // the old picture zooms into the row, the new one fades in at the end
      const fade = Math.max(0, (k - 0.55) / 0.45);
      st.old.instance.draw({ now, alpha: 1 - fade, zoom: { row: a.row, t: e } });
      cur.instance.draw({ now, alpha: fade, zoom: null });
    } else {
      // the new picture shrinks from the row that was the zoom root
      const appear = Math.min(1, k / 0.35);
      st.old.instance.draw({ now, alpha: 1 - appear, zoom: null });
      cur.instance.draw({ now, alpha: appear, zoom: { row: a.row, t: 1 - e } });
    }
    if (k < 1) return true;
    st.anim = null;
    st.old.instance.dispose();
    st.old = null;
    queueMicrotask(() => (syncHover("picture"), remark())); // the block under the pointer, in the new picture
    return drawMain(now);
  }
  const more = cur.instance.draw({ ...steady(now), shade: st.marking?.shade });
  return overLabels(tc, now) || more || st.recolor !== null || st.lightUp !== null;
}
/** The picture where nothing moves: the colours of another class level coming in, new known places
 * lighting up. Under 「减少动画」 both are there at once. */
function steady(now: number): DrawPass {
  const share = (since: number | null, ms: number) => (since === null || reduced.value ? 1 : Math.min(1, Math.max(0, (now - since) / ms)));
  const [mix, light] = [share(st.recolor, RECOLOR_MS), share(st.lightUp, ENTER_MS)];
  if (mix === 1) st.recolor = null;
  if (light === 1) st.lightUp = null;
  return { now, alpha: 1, zoom: null, mix: easeOut(mix), glow: entering(light) };
}
function clearLabels(tc: HTMLCanvasElement): void {
  const ctx = tc.getContext("2d")!;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, tc.width, tc.height);
}
/** The trail and the change flashes; true while they move. */
function overLabels(tc: HTMLCanvasElement, now: number): boolean {
  const ctx = tc.getContext("2d")!;
  const px = st.cur!.frame.info.dpr;
  let more = false;
  if (st.trail.length) {
    st.trail = drawTrail(ctx, st.trail, now, px);
    more = st.trail.length > 0;
  }
  if (st.flash) {
    if (drawFlash(ctx, st.flash, now, reduced.value, px)) more = true;
    else st.flash = null;
  }
  return more;
}
/** The labels again, fainter or as ever: the picture itself is as it was. */
function drawLabels(): void {
  const { cur } = st;
  const tc = textCanvas.value;
  if (!cur || !tc || st.anim || st.quiet || tc.width !== cur.frame.info.width) return;
  const now = performance.now();
  clearLabels(tc);
  cur.instance.drawLabels({ ...steady(now), shade: st.marking?.shade });
  overLabels(tc, now);
}
// on a canvas of their own: what lies in a recycle bin, and the folders still being scanned
// breathing over it (UI-TM-42)
function drawBreathing(now: number): boolean {
  const bc = breathCanvas.value;
  const cur = st.cur;
  if (!bc || !cur) return false;
  const { reduced: still, trashMode: mode } = live();
  if (!st.breath.length && !st.trash.length) {
    fit(bc, 0, 0); // nothing over the view: no full-size layer kept (8–12 B a pixel)
    return false;
  }
  const W = cur.frame.info.width;
  const H = cur.frame.info.height;
  fit(bc, W, H);
  const ctx = bc.getContext("2d")!;
  ctx.clearRect(0, 0, W, H);
  const moving = trashMoves(st.trash, mode, still);
  if (!st.anim) {
    drawTrash(ctx, st.trash, now, moving, cur.frame.info.dpr, binLabel);
    drawBreath(ctx, st.breath, now, still, cur.frame.info.dpr);
  }
  return (st.breath.length > 0 && !still) || moving || st.anim !== null; // after a transition: draw again
}
// the bin's light and dashes move at 30 frames a second at most
function ambientGap(): number {
  const { pace, reduced: still, trashMode: mode } = live();
  if (st.breath.length) return breathGap(pace, true, still);
  return trashMoves(st.trash, mode, still) ? Math.max(pace.fpsGap, FPS_GAP["30"]!) : 0;
}
const loops = {
  main: new FrameLoop(drawMain, () => frameGap(live().pace, { user: st.anim !== null || st.trail.length > 0 || st.recolor !== null || st.lightUp !== null, ambient: st.flash !== null })),
  breath: new FrameLoop(drawBreathing, ambientGap),
  // what is lit: its layer once per change, then only how much of it is seen
  marks: new FrameLoop((now) => st.marking?.step(now, reduced.value) ?? false, () => 0),
};

// ---------------------------------------------------------------- the context

/** There is no picture, or nothing can be lit in it, and why: said in its place (NoPicture.vue). */
const trouble = shallowRef<{ what: "picture" | "marks"; how: Trouble; detail: string; tried: boolean } | null>(null);
let trying = false;
function failed(what: "picture" | "marks", err: GlError, tried = trying): void {
  console.error(err);
  if (what === "marks" && trouble.value?.what === "picture") return;
  trouble.value = { what, how: err.how, detail: err.message, tried };
  if (what === "marks") return queueMicrotask(remark); // no veil over what can't be lit
  loops.main.stop();
  onLeave(); // nothing of the picture is under the pointer
  if (err.how !== "broken") return;
  // the next frame begins from nothing: the visualization is asked for its program again
  st.marking?.cut();
  st.old?.instance.dispose();
  st.cur?.instance.dispose();
  st.old = st.cur = st.anim = null;
}
/** Draws something; what the graphics don't do is said, anything else is a mistake of the program's. */
function draws(work: () => void): void {
  try {
    work();
  } catch (err) {
    if (!(err instanceof GlError)) throw err;
    failed("picture", err);
  }
}
/** The canvases, made anew: one whose context is gone for good never gets another. */
const canvases = ref(0);
async function again(): Promise<void> {
  releaseContext?.();
  releaseContext = null;
  canvases.value++;
  await nextTick();
  if (!host.value) return;
  trying = true;
  if (acquire()) {
    trouble.value = null;
    applyFrame();
  }
  trying = false;
}

let releaseContext: (() => void) | null = null;
/** A context that is lost without having said so is waited for as well (watchContext). */
let lookAtContext: (() => void) | null = null;
/** Has the marks' layer made ready while nothing else is to be done, before something is pointed at. */
let warm: (() => void) | null = null;

function acquire(): boolean {
  const canvas = glCanvas.value;
  const text = textCanvas.value?.getContext("2d");
  if (!canvas || !text) return false;
  let glc: GlContext;
  try {
    glc = acquireGl(canvas);
  } catch (err) {
    if (!(err instanceof GlError)) throw err;
    failed("picture", err);
    return false;
  }
  st.glc = glc;
  st.ctx = { canvas, gl: glc.gl, text, shared: (key, make) => glc.shared(key, make) };
  st.hoverView = new HoverView(hoverUnder.value!, hoverOver.value!);
  const lit = new MarkLayer(markCanvas.value!, (why) => {
    if (why) failed("marks", why);
    else if (trouble.value?.what === "marks") trouble.value = null;
  });
  st.marking = new Marking(lit, markCanvas.value!, { full: veilFull.value!, light: veilLight.value! }, {
    make: marksOf,
    shown: (full, light) => {
      marksShown(full, light);
      showHover();
    },
    labels: drawLabels,
    again: remark,
    level: (full, light) => {
      levels = [full, light];
      fadeTags();
    },
  });
  st.marking.colors();
  warm = () => {
    if (typeof requestIdleCallback === "function") requestIdleCallback(() => st.marking && st.cur && lit.warm(st.cur.frame.layout === "polar.v1"), { timeout: 3000 });
  };
  // the GL objects went with the context: the instances make theirs again, the last frame is painted again
  const restored = () => {
    if (trouble.value?.what === "picture") trouble.value = null;
    glc.restored();
    draws(() => {
      st.old?.instance.contextRestored();
      st.old?.instance.dispose();
      st.old = null;
      st.anim = null;
      if (st.cur) {
        st.cur.instance.contextRestored();
        if (st.settings) st.cur.instance.setFrame(st.cur.frame, st.settings);
      }
    });
    // (a context that is about to go gives nothing before it says so: that looked like a driver that
    // doesn't take the program, and there is no picture left to go on from)
    if (!st.cur) applyFrame();
    else if (trouble.value?.what !== "picture") loops.main.run();
    syncHover("picture"); // a transition cut short never reaches its end
    remark();
  };
  const second = trying;
  const watch = watchContext(canvas, {
    isLost: () => glc.lost,
    lost: () => loops.main.stop(),
    back: restored,
    gone: () => failed("picture", new GlError("lost", ""), second),
  });
  lookAtContext = watch.look;
  watch.look();
  releaseContext = () => {
    watch.stop();
    lookAtContext = null;
    loops.main.stop();
    loops.breath.stop();
    loops.marks.stop();
    st.marking?.drop();
    st.marking = null;
    st.hoverView?.clear();
    st.hoverView = null;
    st.old?.instance.dispose();
    st.cur?.instance.dispose();
    st.old = null;
    st.cur = null;
    st.anim = null;
    st.ctx = null;
    st.glc = null;
    glc.release();
    // the 2D layers' backings go now, not at the next major GC (a remount sizes them again)
    for (const c of [textCanvas.value, breathCanvas.value]) if (c) fit(c, 0, 0);
  };
  return true;
}

// a hidden window (minimized, or covered: Chromium reports both) keeps no canvas memory: the GL
// context is given up (WebViews never sleep WebGL drawing buffers) and the 2D layers shrink to
// nothing; when it shows again, the context comes back and the last frame is painted again
let lose: WEBGL_lose_context | null = null;
function onVisibility(): void {
  const glc = st.glc;
  if (document.hidden) {
    if (!glc || glc.lost) return;
    lose = glc.gl.getExtension("WEBGL_lose_context");
    if (!lose) return;
    loops.main.stop();
    loops.breath.stop();
    lose.loseContext(); // watchContext keeps it restorable
    loops.marks.stop();
    st.marking?.cut();
    st.marking?.rest();
    st.hoverView?.clear();
    for (const c of [textCanvas.value, breathCanvas.value]) if (c) fit(c, 0, 0);
  } else if (lose) {
    const back = lose;
    lose = null;
    back.restoreContext(); // webglcontextrestored: the instances make their objects, the frame is painted
    loops.breath.run();
    showHover();
    remark();
  }
}

// ---------------------------------------------------------------- frames

const frame = computed(() => view.value?.frame ?? null);
const colorMode = computed(() => (view.value?.state.color_mode ?? "class") as ColorMode);
// the colours of 「类别粗细」 and the folders the program knows: they go with the frame, so that all
// that asks for a row's fill has them
const shades = useApp((s) => (void s.theme, frame.value ? shadesFor(props.viewId, frame.value, s) : null));
const knownRows = useApp((s) => (frame.value ? knownFor(props.viewId, frame.value, s) : null));

/** A new frame, or a colour-mode / paint-setting change: hand it to the component. */
function applyFrame(): void {
  draws(() => {
    handOver();
    // (one visualization may fail where another is drawn)
    if (trouble.value?.how === "broken" && trouble.value.what === "picture") trouble.value = null;
  });
}
function handOver(): void {
  const f = frame.value;
  if (!f || !st.ctx) return;
  const component = componentFor(f.layout);
  if (!component) return;
  const g = component.geometry;
  const other = f === st.cur?.frame && (f.shades ?? null) !== shades.value;
  f.shades = shades.value;
  f.known = knownRows.value;
  const mode = trashMode.value;
  const still = reduced.value;
  const settings: PaintSettings = {
    colorMode: colorMode.value,
    classIds: classIds.value,
    classColors: colors.value,
    scanning: scanning.value,
    formatSize: (b) => fmtSize(b),
    formatInt: (n) => fmtInt(n),
    formatDelta: (b) => fmtDelta(b),
    haloLevels: haloLevels.value,
    hoverHighlight: hoverHighlight.value,
    selectionShadow: selectionShadow.value,
    fontScale: fontScale.value,
    levelContrast: levelContrast.value,
    borderContrast: borderContrast.value,
    reduced: still,
    // the compare colour scale counts the rows this visualization fills
    diffTiers: f.delta ? diffTiers(maxChange(f.delta, f.kind, (row) => g.filled(f, row))).tiers : null,
  };
  if (st.cur && f === st.cur.frame) {
    // same frame, new colour mode or paint setting: repaint in place; not while the frame of
    // another visualization is on its way (the colour mode already is that one's)
    if (view.value?.state.visual === f.info.visual) {
      const fade = other && !still && !st.anim && st.settings?.colorMode === "class" && settings.colorMode === "class" && st.settings.classColors === settings.classColors; // not with another theme
      st.settings = settings;
      st.cur.instance.setFrame(st.cur.frame, settings, fade);
      st.recolor = fade ? performance.now() : null;
      st.hoverView?.clear(); // in the new colours
      showHover();
    }
    st.marking?.colors();
    if (!st.anim) loops.main.run();
    remark(); // in the new colours
    st.trash = mode === "off" ? [] : trashMarks(g, f, f.info.dpr);
      loops.breath.run(); // 「减少动画」 or 「回收站特效」 may have changed: move again or hold still
    return;
  }
  st.light.dropped(); // another frame, its own rows: none lit
  st.hoverView?.clear();
  const zoomKey = view.value?.state.zoom_key ?? null;
  const prevZoom = st.lastZoomKey;
  st.lastZoomKey = zoomKey;
  const prev = st.cur;
  const sameSize = !!prev && prev.frame.info.width === f.info.width && prev.frame.info.height === f.info.height;
  const tr = prev && sameSize ? transitionFor(prev.frame, f, f.info.reason, zoomKey, prevZoom) : null;
  const duration = !tr || still ? 0 : tr.kind === "swap" ? SWAP_MS : zoomMs.value;
  const anim: Transition | null = tr && duration > 0 ? { ...tr, start: performance.now(), duration } : null;
  if (st.old) st.old.instance.dispose();
  st.old = null;
  if (prev && !anim && prev.component === component) {
    // the same visualization without an animation: its instance and buffers go on
    prev.instance.setFrame(f, settings);
    st.cur = { ...prev, frame: f };
  } else {
    const instance = component.create(st.ctx);
    instance.setFrame(f, settings);
    if (anim) st.old = prev;
    else prev?.instance.dispose();
    st.cur = { component, instance, frame: f };
  }
  st.anim = anim;
  st.recolor = null;
  // after a transition they light up in the picture that is there then
  st.lightUp = !still && [...(f.known?.values() ?? [])].some((k) => k.fresh) ? performance.now() + (anim?.duration ?? 0) : null;
  st.settings = settings;
  st.flash = flashOf(g, f, f.info.flash ?? [], performance.now());
  if (prev && prev.frame.info.generation !== f.info.generation) st.before = [prev.frame, ...st.before.filter((x) => x.info.generation !== prev.frame.info.generation)].slice(0, 2);
  // a picture on its way in has no marks, they come at its end; one in place of the last has them at once
  if (anim || !prev) st.marking?.cut();
  else {
    st.quiet = true; // (the labels are drawn with the picture)
    remark();
    st.quiet = false;
  }
  loops.main.run();
  st.breath = breathingRows(g, f, f.info.dpr);
  st.trash = mode === "off" ? [] : trashMarks(g, f, f.info.dpr);
  loops.breath.run();
  syncHover("picture");
  quoting.drawn();
  if (!anim) remark(); // (as it was: nothing to do)
  warm?.();
}
watch(
  [frame, colorMode, unitEpoch, theme, haloLevels, hoverHighlight, selectionShadow, fontScale, levelContrast, borderContrast, colors, scanning, reduced, trashMode, shades, knownRows],
  applyFrame,
);

watch([() => view.value?.marks, () => view.value?.hint], remark);

// viewport: tell the backend (≥ 10 updates a second while resizing, UI-TM-05); a new device pixel
// ratio (another monitor) is sent again even when the size stays
watch(
  [host, () => props.viewId, dpr] as const,
  ([el, viewId], _old, onCleanup) => {
    if (!el || typeof ResizeObserver === "undefined") return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let last = 0;
    const send = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return;
      last = performance.now();
      void setViewSettings(viewId, { viewport: { width: rect.width, height: rect.height, dpr: window.devicePixelRatio || 1 } });
    };
    const ro = new ResizeObserver(() => {
      if (timer) clearTimeout(timer);
      if (performance.now() - last > 100) send();
      timer = setTimeout(send, 60);
    });
    ro.observe(el);
    onCleanup(() => {
      ro.disconnect();
      if (timer) clearTimeout(timer);
    });
  },
  { flush: "post" },
);

// what the shell asks about a row: its box, where its menu goes (context menu, Shift+F10)
watch(
  [host, () => props.viewId] as const,
  ([el, viewId], _old, onCleanup) => {
    if (!el) return;
    const where = (hit: Hit) => {
      const cur = st.cur;
      const canvas = glCanvas.value;
      const b = cur && canvas ? cur.component.geometry.bounds(cur.frame, hit) : null;
      if (!cur || !canvas || !b) return null;
      const rect = canvas.getBoundingClientRect();
      return { cur, b, rect, k: rect.width / cur.frame.info.width };
    };
    const handle: HostHandle = {
      element: el,
      boundsCss(hit) {
        const w = where(hit);
        return w ? scaled(w.b, w.k) : null;
      },
      menuAnchor(hit) {
        const w = where(hit);
        if (!w) return null;
        const { cur, b, rect, k } = w;
        // beside a block: near its top (a tall folder's menu stays by its title); at a sector:
        // its label point
        const a =
          cur.component.hoverPlacement === "beside"
            ? { x: b.x + b.w / 2, y: b.y + Math.min(b.h / 2, 24 * cur.frame.info.dpr) }
            : (cur.component.geometry.anchor(cur.frame, hit, "label") ?? { x: b.x + b.w / 2, y: b.y + b.h / 2 });
        const at = { x: rect.left + a.x * k, y: rect.top + a.y * k };
        // a sector's box can be the whole disc: such components keep clear of the label point only
        const s = scaled(b, k);
        const avoid = cur.component.hoverPlacement === "pointer" ? pointerBox(at) : { ...s, x: rect.left + s.x, y: rect.top + s.y };
        return { ...at, avoid };
      },
    };
    hosts.set(viewId, handle);
    onCleanup(() => {
      if (hosts.get(viewId) === handle) hosts.delete(viewId);
    });
  },
  { flush: "post" },
);

onMounted(() => {
  if (acquire()) {
    // what the watchers above did not hand over while there was no context yet
    applyFrame(); // lights the hovered row too (syncHover), the one lit from outside included
  }
  document.addEventListener("visibilitychange", onVisibility);
});
// the pointer is on nothing of a picture that is gone (nor is its frame kept for that)
watch(() => props.viewId, (_now, gone) => underPointer(gone, null, HIT_NONE));
onBeforeUnmount(() => {
  underPointer(props.viewId, null, HIT_NONE);
  document.removeEventListener("visibilitychange", onVisibility);
  releaseContext?.();
  releaseContext = null;
});

// ---------------------------------------------------------------- pointer

function toCanvasAt(clientX: number, clientY: number) {
  const cur = st.cur;
  const canvas = glCanvas.value;
  if (!cur || !canvas) return null;
  const rect = canvas.getBoundingClientRect();
  const f = cur.frame;
  const px = (clientX - rect.left) * (f.info.width / rect.width);
  const py = (clientY - rect.top) * (f.info.height / rect.height);
  return { cur, f, rect, hit: cur.component.geometry.hitTest(f, px, py) };
}
type At = NonNullable<ReturnType<typeof toCanvasAt>>;
const toCanvas = (ev: MouseEvent) => toCanvasAt(ev.clientX, ev.clientY);

function hoverInfo(p: At, clientX: number, clientY: number): HoverInfo {
  const pointer = { x: clientX - p.rect.left, y: clientY - p.rect.top };
  const b = p.cur.component.geometry.bounds(p.f, p.hit);
  return {
    viewId: props.viewId,
    frame: p.f,
    target: p.hit,
    avoid: b ? scaled(b, p.rect.width / p.f.info.width) : pointerBox(pointer),
    pointer,
    placement: p.cur.component.hoverPlacement,
  };
}

/** Why the hovered row is worked out again: a new picture (or the end of a transition, a context
 * back), the pointer moved or left, or the row lit from outside changed. */
type HoverWhy = "picture" | "move" | "leave";

// The hovered row and its card, in one place for every cause (visual/hover.ts): worked out from
// where the pointer is and the row lit from outside, for the picture on screen. So a new picture
// under a still pointer (a file change, a scan's progress) lights the block under it again and
// keeps its card up with this frame's numbers; nothing is lit while a transition runs (its end
// calls this again).
/** What shows the row that is lit. The picture stays as it is: only this changes. */
function showHover(): void {
  const { cur, hoverView } = st;
  if (!cur || !hoverView) return;
  const look = st.anim ? NO_HOVER : cur.instance.hover(st.light.row);
  // under a veil the folders' headers and labels stay faint: only the line, and the disc's words
  hoverView.show(st.marking?.shade ? { under: look.under, over: look.over.filter((p) => p.key.startsWith("centre")) } : look, cur.frame.info.dpr);
}
function syncHover(why: HoverWhy): void {
  const cur = st.cur;
  const at = st.pointer;
  const moving = st.anim !== null;
  const p = cur && at && !moving ? toCanvasAt(at.x, at.y) : null;
  const before = st.light.row;
  const hit = hoverTarget({ frame: cur?.frame ?? null, moving, pointer: p ? p.hit : null });
  if (cur && hit !== before) {
    if (why === "move" && trailOn.value && !reduced.value && before !== HIT_NONE) {
      const mark = trailMark(cur.component.geometry, cur.frame, before, performance.now());
      if (mark) st.trail.push(mark);
    }
    st.light.set(hit);
    showHover();
    if (st.trail.length) loops.main.run();
  }
  // the row of a list that stands for it is pointed out
  if (hit !== before || why === "picture") underPointer(props.viewId, cur?.frame ?? null, hit);
  // the card is the pointer's: up for its row, with a new picture's numbers, and moving along
  // with a pointer it follows
  if (!p || !at || p.hit === HIT_NONE) {
    if (why !== "move" || hit !== before) emit("hover", null);
  } else if (why !== "move" || hit !== before || p.cur.component.hoverPlacement === "pointer") {
    emit("hover", hoverInfo(p, at.x, at.y));
  }
}

function onMove(ev: MouseEvent): void {
  st.pointer = { x: ev.clientX, y: ev.clientY };
  syncHover("move");
}

function onLeave(): void {
  st.pointer = null;
  syncHover("leave");
}

// the zoom root's bar or disc: a click shows it in the details panel (no selection), a double
// click goes up a level, a right click opens its menu
function onClick(ev: MouseEvent): void {
  if (quoting.took()) return;
  const p = toCanvas(ev);
  if (!p) return;
  void viewCall(props.viewId, "view.select", { key: p.hit >= 0 ? p.f.key[p.hit]! : null });
}

function onDouble(ev: MouseEvent): void {
  if (quoting.was()) return;
  const p = toCanvas(ev);
  if (!p) return;
  if (p.hit >= 0) void viewCall(props.viewId, "view.zoom", { key: p.f.key[p.hit]! });
  else if (p.hit === HIT_ROOT) void viewCall(props.viewId, "view.up");
}

// what the user points a plugin to (docs/plugins.md, section 5.5)
const quoting = useQuoting({
  viewId: () => props.viewId,
  host,
  picture: () => (st.cur && !st.anim && glCanvas.value ? { f: st.cur.frame, g: st.cur.component.geometry, rect: glCanvas.value.getBoundingClientRect() } : null),
  name: (f, hit) => rowTitle(f, hit, { scanning: scanning.value, formatInt: (n) => fmtInt(n) }).line1 ?? "",
});
const picked = quoting.picked;
onBeforeUnmount(quoting.clear);

function onMenu(ev: MouseEvent): void {
  ev.preventDefault();
  const p = toCanvas(ev);
  if (!p || p.hit === HIT_NONE || (p.hit === HIT_ROOT && !p.f.info.root)) return;
  void viewCall(props.viewId, "view.select", { key: p.hit >= 0 ? p.f.key[p.hit]! : null });
  emit("menu", p.hit, p.f, ev);
}

// (⌘Esc is the system's on macOS 26: the page never hears of it. ⌘. is how a Mac cancels)
const quoteSays = (n: number): string => (window.sk?.platform === "darwin" ? t("选了 {n} 项，松开 ⌘ 就引用给插件，⌘. 不引用", { n: fmtInt(n) }) : t("选了 {n} 项，松开 Ctrl 就引用给插件，Esc 不引用", { n: fmtInt(n) }));

const empty = computed(() => {
  const f = frame.value;
  return !!f && f.count === 0 && !(f.info.root && f.info.root.size > 0);
});
</script>

<template>
  <div ref="host" class="treemap" :data-view-id="viewId" @mousemove="onMove" @mouseleave="onLeave" @click="onClick" @dblclick="onDouble" @contextmenu="onMenu" @pointerdown="quoting.onDown" @pointermove="quoting.onMove" @pointerup="quoting.onUp" @pointercancel="quoting.clear">
    <canvas :key="`gl${canvases}`" ref="glCanvas" class="treemap-layer" />
    <div ref="veilFull" class="mark-veil" />
    <div ref="veilLight" class="mark-veil" />
    <canvas :key="`marks${canvases}`" ref="markCanvas" class="mark-canvas" width="1" height="1" />
    <div ref="hoverUnder" class="hover-look" />
    <canvas ref="textCanvas" class="treemap-layer" />
    <div ref="hoverOver" class="hover-look" />
    <canvas ref="breathCanvas" class="treemap-layer" />
    <LookMarks v-if="looks.length" :boxes="looks" />
    <MarkTags v-if="tagged.full?.marks.some((m) => m.badge || m.ring)" ref="fullTags" :set="tagged.full" />
    <MarkTags v-if="tagged.light?.chips.length" ref="lightTags" :set="tagged.light" />
    <div v-if="pointing || unsaid.length" ref="corner" class="mark-from" role="status">
      <template v-if="pointing">{{ pointing }}</template>
      <span v-for="c in words?.chips" :key="c.text" class="sr-only">{{ said(c.text) }}</span>
      <span v-for="(what, i) in unsaid.slice(0, UNSAID)" :key="i" class="mark-what">{{ unsaidLine(what) }}</span>
      <span v-if="unsaid.length > UNSAID" class="mark-what">{{ t("还有 {n} 处", { n: unsaid.length - UNSAID }) }}</span>
    </div>
    <svg v-if="picked" class="quote-picked" :viewBox="`0 0 ${picked.w} ${picked.h}`" preserveAspectRatio="none" aria-hidden="true">
      <path :d="picked.path" />
      <rect v-if="picked.frame" v-bind="{ x: picked.frame.x, y: picked.frame.y, width: picked.frame.w, height: picked.frame.h }" />
    </svg>
    <div v-if="picked" class="quote-count" role="status">{{ quoteSays(picked.n) }}</div>
    <MarkNote v-if="noted?.said.note" ref="note" :about="noted" :view-id="viewId" />
    <div v-if="empty" class="treemap-empty">{{ view?.state.compare ? t("两次之间没有变化") : t("这里没有任何占用空间的内容") }}</div>
    <NoPicture v-if="trouble" v-bind="trouble" @again="again" />
  </div>
</template>
