// The two ways to point a plugin to blocks of a picture with the mouse (docs/plugins.md, section 5.5):
// with Ctrl (⌘ on a Mac) held, a frame around some or a click on one after the other, given when the
// key is let go; and a block dragged to the plugin's page. The same for every visualization: what a
// frame touches they say themselves (`VisualGeometry.touches`).

import { type Ref, shallowRef } from "vue";

import { type Quote, quote, quoteTo, takers } from "@/state/quote";
import { pluginInSight } from "@/state/plugins";
import { get, set } from "@/state/store";
import { Kind } from "@/visual/frame";
import { hitOfKey } from "@/visual/hover";
import { SvgPath } from "@/visual/hoverLook";
import { meant } from "@/visual/picking";
import { type Box, type Hit, HIT_NONE, type VisualFrame, type VisualGeometry } from "@/visual/types";

/** Pointer travel that makes a drag of a click, CSS px. */
const DRAG = 5;
/** So close to the edge of the picture a frame reaches it, CSS px. */
const EDGE = 8;

/** What is drawn over the picture, in its px. */
export interface Picked {
  w: number;
  h: number;
  path: string;
  frame: Box | null;
  n: number;
}

interface Picture {
  f: VisualFrame;
  g: VisualGeometry;
  rect: DOMRect;
}

const held = (e: MouseEvent | KeyboardEvent): boolean => (window.sk?.platform === "darwin" ? e.metaKey : e.ctrlKey);
const isKey = (e: KeyboardEvent): boolean => e.key === (window.sk?.platform === "darwin" ? "Meta" : "Control");
/** The free and the unknown space are no items: they are pointed to by their menu. */
const isItem = (f: VisualFrame, row: number): boolean => f.kind[row] !== Kind.FREE && f.kind[row] !== Kind.UNKNOWN;

export function useQuoting(o: { viewId: () => string; host: Ref<HTMLElement | null>; picture: () => Picture | null; name: (f: VisualFrame, hit: Hit) => string }) {
  const picked = shallowRef<Picked | null>(null);
  const keys = new Set<number>();
  /** of what picture they are: its numbering, and the folder it shows */
  let of = "";
  let generation = 0;
  let frame: Box | null = null;
  /** where the button went down, and on what; `drag`: towards a plugin */
  let down: { x: number; y: number; id: number; key: number; drag: boolean; moved: boolean } | null = null;
  /** The key was let go while the button is down. The button's own event can still say it is held: when
   *  both are let go at once, WebKitGTK sends the key's first. */
  let letGo = false;
  let last = { x: 0, y: 0 };
  /** the click that comes after the button is up is part of it */
  let took = false;
  /** and so is a double click: it was two of them */
  let ours = false;

  const sameAs = (f: VisualFrame) => `${f.layout} ${f.info.generation} ${f.info.breadcrumb.map((c) => c.label).join("/")}`;
  const at = (p: Picture, x: number, y: number) => ({ x: ((x - p.rect.left) * p.f.info.width) / p.rect.width, y: ((y - p.rect.top) * p.f.info.height) / p.rect.height });

  function draw(): void {
    const p = o.picture();
    if (!p || (!keys.size && !frame)) return void (picked.value = null);
    const now = new Set(keys);
    if (frame) for (const k of inFrame(p)) now.add(k);
    const out = new SvgPath();
    for (const k of now) p.g.path(p.f, hitOfKey(p.f, k), p.f.info.dpr, out);
    picked.value = { w: p.f.info.width, h: p.f.info.height, path: out.toString(), frame, n: now.size };
  }
  const inFrame = (p: Picture): number[] => (frame ? meant(p.f, p.g.touches(p.f, frame)).filter((r) => isItem(p.f, r)).map((r) => p.f.key[r]!) : []);

  function clear(): void {
    if (down) o.host.value?.releasePointerCapture?.(down.id);
    keys.clear();
    [down, frame] = [null, null];
    picked.value = null;
    if (get().quoteDrag) set({ quoteDrag: null });
    window.removeEventListener("keyup", onKeyUp, true);
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("blur", clear);
  }
  /** Another picture: what was pointed to in the one before is over when it is numbered anew, or shows
   *  something else; with a file's change alone it goes on. */
  function drawn(): void {
    if (!keys.size && !down) return;
    const p = o.picture();
    if (!p || sameAs(p.f) !== of) return clear();
    for (const k of keys) if (hitOfKey(p.f, k) === HIT_NONE) keys.delete(k);
    draw();
  }
  function begin(p: Picture): void {
    if (!keys.size) [of, generation] = [sameAs(p.f), p.f.info.generation];
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", clear);
  }

  function onDown(e: PointerEvent): void {
    took = ours = letGo = false;
    if (e.button !== 0 || !e.isTrusted || !takers(get(), o.viewId()).length) return;
    const p = o.picture();
    if (!p) return;
    const pt = at(p, e.clientX, e.clientY);
    const hit = p.g.hitTest(p.f, pt.x, pt.y);
    const key = hit >= 0 && isItem(p.f, hit) ? p.f.key[hit]! : -1;
    const drag = !held(e);
    // dragged only to a plugin that is there and takes it
    if (drag && (key < 0 || !receiver())) return;
    if (!drag) e.preventDefault();
    begin(p);
    down = { x: e.clientX, y: e.clientY, id: e.pointerId, key, drag, moved: false };
    took = ours = !drag;
  }
  const receiver = () => {
    const s = get();
    return s.plugin?.phase === "ready" && s.plugin.at !== "tab" && pluginInSight(s) ? takers(s, o.viewId()).find((x) => x.id === s.plugin?.id) : undefined;
  };
  /** the place of the plugin's page */
  const over = (e: PointerEvent): boolean => {
    const r = document.querySelector(".plugin-place")?.getBoundingClientRect();
    return !!r && e.clientX >= r.left && e.clientX < r.right && e.clientY >= r.top && e.clientY < r.bottom;
  };

  function onMove(e: PointerEvent): void {
    last = { x: e.clientX, y: e.clientY };
    const p = down && o.picture();
    if (!down || !p) return;
    if (!down.moved && Math.hypot(e.clientX - down.x, e.clientY - down.y) < DRAG) return;
    if (!down.moved) {
      down.moved = took = true;
      o.host.value?.setPointerCapture?.(down.id); // (from here on: before, it would take the click away)
    }
    if (down.drag) return set({ quoteDrag: { what: o.name(p.f, hitOfKey(p.f, down.key)), x: e.clientX, y: e.clientY, over: over(e) } });
    const [a, b] = [at(p, down.x, down.y), at(p, e.clientX, e.clientY)];
    // (nobody can begin outside of the picture: close to its edge is all of the way)
    const near = (EDGE * p.f.info.width) / p.rect.width;
    const side = (u: number, v: number, end: number): [number, number] => [Math.min(u, v) <= near ? 0 : Math.min(u, v), Math.max(u, v) >= end - near ? end : Math.max(u, v)];
    const [[x0, x1], [y0, y1]] = [side(a.x, b.x, p.f.info.width), side(a.y, b.y, p.f.info.height)];
    frame = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    draw();
  }

  function onUp(e: PointerEvent): void {
    const p = o.picture();
    const d = down;
    if (!d || !p) return;
    if (d.drag) {
      const to = d.moved && over(e) ? receiver() : undefined;
      clear();
      if (to) void quoteTo(to.id, mine([d.key]));
      return;
    }
    if (d.moved) for (const k of inFrame(p)) keys.add(k);
    else if (d.key >= 0 && !keys.delete(d.key)) keys.add(d.key);
    if (d.moved) o.host.value?.releasePointerCapture?.(d.id);
    [down, frame] = [null, null];
    draw();
    if (letGo || !held(e)) give(); // let go of the key first
  }
  const mine = (all: number[]): Quote => ({ viewId: o.viewId(), generation, from: "items", keys: all });
  function give(): void {
    const all = [...keys];
    clear();
    if (all.length) quote(mine(all), last);
  }

  function onKeyUp(e: KeyboardEvent): void {
    if (!isKey(e)) return;
    if (down) letGo = true;
    else give();
  }
  function onKeyDown(e: KeyboardEvent): void {
    if (isKey(e)) letGo = false;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      clear();
    } else if (!isKey(e) && !down?.drag) clear(); // a shortcut: Ctrl was held for that
  }

  return {
    picked,
    drawn,
    clear,
    onDown,
    onMove,
    onUp,
    /** Whether the button went down for that the last time. */
    was: (): boolean => ours,
    /** Whether a click is the end of that, and no click on the picture. */
    took: (): boolean => {
      const was = took;
      took = false;
      return was;
    },
  };
}
