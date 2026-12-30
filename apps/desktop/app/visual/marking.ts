// What is lit in a view, on its way in and out (UI-SPEC UI-VZ-33): the full marks of a plugin and the
// light ones of what is pointed at, on the layer between the blocks and their labels (markLayer.ts),
// over a veil. The layer is drawn once per change; after that only opacities change. The labels of
// what isn't lit are drawn fainter once, when the veil comes, and as before once it goes.

import { Shapes, STRIDE } from "./lit";
import { CLEAR } from "./markPaint";
import { type MarkLayer, seenThrough, veils } from "./markLayer";
import { eased, Fade, HINT_FADE_MS, HINT_HOLD_MS, MARK_FADE_MS, type MarkSet } from "./marks";
import { type Box, HIT_ROOT, type Shade } from "./types";

/** Without anything lit the layer is kept this long for the next one. */
export const REST_MS = 4000;
/** What is pointed at isn't known for this picture yet (the tree has been numbered anew): what is
 *  lit stays this long, and goes only then. */
export const HOLD_MS = 1000;

/** The same marks, in place: nothing has to be drawn. */
export function sameMarks(a: MarkSet, b: MarkSet): boolean {
  if (a === b) return true;
  const [p, q] = [a.shapes, b.shapes];
  if (p.count !== q.count || a.dpr !== b.dpr || a.space.w !== b.space.w || a.space.h !== b.space.h) return false;
  for (let i = 0; i < p.count * STRIDE; i++) if (p.data[i] !== q.data[i]) return false;
  return true;
}
const sameRows = (a: MarkSet | null, b: MarkSet | null): boolean => a === b || (!!a && !!b && a.veiled === b.veiled && a.how.length === b.how.length && a.how.every((x, i) => x === b.how[i]) && a.rows.includes(HIT_ROOT) === b.rows.includes(HIT_ROOT));

export interface MarkingHooks {
  /** the marks of a kind as they are now, their shapes into `out`; null: none here. `now`: those on
   * the screen, to be handed back (`held`) as long as it isn't known what they are in this picture */
  make(light: boolean, now: MarkSet | null, out: Shapes): Made;
  /** the time that marks are held for is over: ask, and step */
  again(): void;
  /** other marks are on the screen */
  shown(full: MarkSet | null, light: MarkSet | null): void;
  /** the labels have to be drawn again: `shade` has changed */
  labels(): void;
  /** for the frame drawn now, 0–1: the notes and numbers come and go with their marks */
  level(full: number, light: number): void;
}

/** `held`: what it is for, when that isn't of this picture yet. The clock runs for as long as it is the
 *  same; then it is `after`, what there is in this picture. */
export type Made = { set: MarkSet | null; held?: object | null; after?: MarkSet | null };

export class Marking {
  /** what the light marks are held for, and until when */
  private hold: { of: object; until: number } | null = null;
  private wake: ReturnType<typeof setTimeout> | undefined;
  private full: MarkSet | null = null;
  private light: MarkSet | null = null;
  private next: { full: MarkSet | null; light: MarkSet | null } = { full: null, light: null };
  private drawn: readonly [MarkSet | null, MarkSet | null] = [null, null];
  private readonly fades = { full: new Fade(), light: new Fade() };
  private dirty = false;
  private shaded: readonly [MarkSet | null, MarkSet | null] = [null, null];
  private spare: Shapes[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** how strong the labels are now; undefined: as ever */
  shade: Shade | undefined;

  constructor(
    private readonly layer: MarkLayer,
    private readonly canvas: HTMLElement,
    private readonly veil: { full: HTMLElement; light: HTMLElement },
    private readonly hooks: MarkingHooks,
  ) {}

  /** What is marked, or what the picture looks like, has changed. */
  ask(): void {
    this.dirty = true;
  }

  /** The next display frame of it; true while there is more to come. */
  step(now: number, still: boolean): boolean {
    let waits = false;
    if (this.dirty) {
      this.dirty = false;
      this.next = { full: this.hooks.make(false, this.full, this.blank()).set, light: null };
      this.next.light = this.lightNow(now);
      const { full, light } = this.fades;
      full.go(this.next.full ? 1 : 0, now, still ? 0 : MARK_FADE_MS);
      light.go(this.next.light ? 1 : 0, now, still ? 0 : HINT_FADE_MS, this.next.light || still ? 0 : HINT_HOLD_MS);
    }
    const { full: F, light: L } = this.fades;
    const holds = !L.on && L.at(now) === 1; // the pointer is only between two rows
    // what goes stays as it is while it fades, unless the other one is there and has to be drawn
    const full = this.next.full ?? (this.next.light ? null : this.full);
    const light = this.next.light ?? (holds || !full ? this.light : null);
    if (full !== this.drawn[0] || light !== this.drawn[1]) {
      if (this.stays(full, light)) this.keep(full, light);
      // the GPU is still at the last one: this one with the next frame, or what is wanted by then
      else if (this.layer.busy()) waits = true;
      else this.draw(full, light);
    }
    this.relabel(F.on ? full : null, L.on || holds ? light : null);

    const [f, l] = [this.full ? eased(F.at(now)) : 0, this.light ? eased(L.at(now)) : 0];
    this.opacity(Math.max(f, l), f, this.light?.veiled === false ? 0 : l, l);
    const moving = F.moving(now) || L.moving(now);
    if (!moving && !waits && !this.dirty && f === 0 && l === 0 && (this.full || this.light)) {
      this.keep(null, null);
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.rest(), REST_MS);
    }
    return moving || waits;
  }

  /** The light marks for now: held ones no longer than HOLD_MS. */
  private lightNow(now: number): MarkSet | null {
    const { set, held, after } = this.hooks.make(true, this.light, this.blank());
    if (!held) {
      this.hold = null;
      clearTimeout(this.wake);
      return set;
    }
    if (this.hold?.of !== held) {
      this.hold = { of: held, until: now + HOLD_MS };
      clearTimeout(this.wake);
      this.wake = setTimeout(this.hooks.again, HOLD_MS + 1);
    }
    return now < this.hold.until ? set : (after ?? null);
  }

  /** What is drawn is just what is wanted: another picture, or the same found again. */
  private stays(full: MarkSet | null, light: MarkSet | null): boolean {
    const [a, b] = this.drawn;
    return !!full === !!a && !!light === !!b && (!full || sameMarks(full, a!)) && (!light || sameMarks(light, b!));
  }

  /** Shapes that nothing on the screen is drawn from. */
  private blank(): Shapes {
    const used = [this.full, this.light, this.next.full, this.next.light].map((s) => s?.shapes);
    const free = this.spare.find((s) => !used.includes(s));
    if (free) return free.reset();
    const made = new Shapes();
    this.spare.push(made);
    return made;
  }

  private draw(full: MarkSet | null, light: MarkSet | null): void {
    const sets = [full, light].filter((s) => s !== null);
    const boxes = sets.map((s) => s.box).filter((b) => b !== null);
    if (boxes.length) {
      const [x0, y0] = [Math.min(...boxes.map((b) => b.x)), Math.min(...boxes.map((b) => b.y))];
      const box: Box = { x: x0, y: y0, w: Math.max(...boxes.map((b) => b.x + b.w)) - x0, h: Math.max(...boxes.map((b) => b.y + b.h)) - y0 };
      clearTimeout(this.timer);
      this.layer.draw({ shapes: sets.map((s) => s.shapes), box, space: sets[0]!.space, dpr: sets[0]!.dpr });
    }
    this.keep(full, light);
  }

  private keep(full: MarkSet | null, light: MarkSet | null): void {
    this.drawn = [full, light];
    if (full === this.full && light === this.light) return;
    [this.full, this.light] = [full, light];
    this.hooks.shown(full, light);
  }

  /** The labels under the veils: fainter by as much as these hide. */
  private relabel(full: MarkSet | null, light: MarkSet | null): void {
    const same = sameRows(full, this.shaded[0]) && sameRows(light, this.shaded[1]);
    this.shaded = [full, light];
    if (same) return;
    if (!full && !light?.veiled) this.shade = undefined;
    else {
      const V = veils();
      const [f, l] = [seenThrough(V.full), seenThrough(V.light)];
      const on = (s: MarkSet | null, row: number) => (!s ? 0 : row < 0 ? (s.rows.includes(row) ? 1 : 0) : s.how[row]!);
      this.shade = (row) => {
        const [a, b] = [on(full, row), on(light, row)];
        if (a === 1 || b === 1) return 1;
        return (full ? f : 1) * (!light?.veiled ? 1 : b === 2 ? 1 - (1 - l) * (1 - CLEAR) : l);
      };
    }
    this.hooks.labels();
  }

  private last = "";
  private opacity(layer: number, full: number, veil: number, light: number): void {
    const key = `${layer} ${full} ${veil} ${light}`;
    if (key === this.last) return;
    this.last = key;
    for (const [e, v] of [[this.canvas, layer], [this.veil.full, full], [this.veil.light, veil]] as const) {
      e.style.opacity = String(v);
      e.style.visibility = v > 0 ? "visible" : "hidden"; // nothing to put together for the compositor
    }
    this.hooks.level(full, light);
  }

  /** Gone at once: another picture is on its way in (a zoom, another visualization). A picture that
   *  only takes the place of the last one (a file changed) is asked for with `ask`: nothing goes out
   *  and comes in again then. (The labels are drawn again with it.) */
  cut(): void {
    this.fades.full.cut();
    this.fades.light.cut();
    this.next = { full: null, light: null };
    this.hold = null;
    clearTimeout(this.wake);
    this.shaded = [null, null];
    this.shade = undefined;
    this.dirty = false;
    this.keep(null, null);
    this.opacity(0, 0, 0, 0);
  }

  /** The memory goes back. */
  rest(): void {
    clearTimeout(this.timer);
    this.spare = [];
    this.layer.rest();
  }

  drop(): void {
    this.cut();
    this.rest();
    this.layer.drop();
  }

  /** The veils' colours, of the theme on the screen. */
  colors(): void {
    const V = veils();
    this.veil.full.style.background = V.full;
    this.veil.light.style.background = V.light;
  }
}

