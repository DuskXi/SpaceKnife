// What is lit in a view, on its way in and out (UI-SPEC UI-VZ-33): the full marks of a plugin and the
// light ones of what is pointed at, on the layer between the blocks and their labels (markLayer.ts),
// over a veil. The layer is drawn once per change; after that only opacities change. The labels of
// what isn't lit are drawn fainter once, when the veil comes, and as before once it goes.

import { Shapes, type Tier } from "./lit";
import { CLEAR } from "./markPaint";
import { type MarkLayer, seenThrough, veils } from "./markLayer";
import { eased, Fade, HINT_FADE_MS, HINT_HOLD_MS, MARK_FADE_MS, type MarkSet } from "./marks";
import type { Box, Shade } from "./types";

/** Without anything lit the layer is kept this long for the next one. */
export const REST_MS = 4000;

export interface MarkingHooks {
  /** the marks of a kind as they are now, their shapes into `out`; null: none here */
  make(light: boolean, was: Tier | null, out: Shapes): MarkSet | null;
  /** other marks are on the screen */
  shown(full: MarkSet | null, light: MarkSet | null): void;
  /** the labels have to be drawn again: `shade` has changed */
  labels(): void;
  /** for the frame drawn now, 0–1: the notes and numbers come and go with their marks */
  level(full: number, light: number): void;
}

export class Marking {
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
      // the GPU is still at the last one: this one with the next frame, or what is wanted by then
      if (this.layer.busy()) waits = true;
      else {
        this.dirty = false;
        this.next = { full: this.hooks.make(false, this.full?.tier ?? null, this.blank()), light: null };
        this.next.light = this.hooks.make(true, this.light?.tier ?? null, this.blank());
        const { full, light } = this.fades;
        full.go(this.next.full ? 1 : 0, now, still ? 0 : MARK_FADE_MS);
        light.go(this.next.light ? 1 : 0, now, still ? 0 : HINT_FADE_MS, this.next.light || still ? 0 : HINT_HOLD_MS);
      }
    }
    const { full: F, light: L } = this.fades;
    const holds = !L.on && L.at(now) === 1; // the pointer is only between two rows
    // what goes stays as it is while it fades, unless the other one is there and has to be drawn
    const full = this.next.full ?? (this.next.light ? null : this.full);
    const light = this.next.light ?? (holds || !full ? this.light : null);
    if (full !== this.drawn[0] || light !== this.drawn[1]) {
      if (!waits && this.layer.busy()) waits = true;
      else if (!waits) this.draw(full, light);
    }
    this.relabel(F.on ? this.full : null, L.on || holds ? this.light : null);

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
    if (full === this.shaded[0] && light === this.shaded[1]) return;
    this.shaded = [full, light];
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

  /** Gone at once: another picture is on its way. (The labels are drawn again with it.) */
  cut(): void {
    this.fades.full.cut();
    this.fades.light.cut();
    this.next = { full: null, light: null };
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

