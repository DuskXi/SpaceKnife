// What shows the row under the pointer (UI-TM-28, UI-TM-29): the white line in it and the light on the
// folders around it. A few small elements over the picture instead of another picture: drawing the
// blocks and their labels again costs 5 to 30 ms of an integrated GPU at 4K for every block the
// pointer goes over, moving a line under one. A component says what there is to show for a row
// (`VisualInstance.hover`), `HoverView` puts it there and changes only what has changed: from one
// block to the next in a folder that is the line alone.

import type { RGBA } from "@/treemap/paint";

import type { Box, PathSink } from "./types";

/** Between the blocks and their labels: a rectangle, or a path (SVG, the picture's pixels). */
export interface HoverShape {
  /** what it is; the same one stays as it is */
  key: string;
  box: Box;
  /** of a rectangle's corners, px */
  radius?: number;
  path?: string;
  fill?: string;
  /** a line along the inside of the edge (a rectangle has either this or a fill) */
  line?: { color: string; width: number };
}

/** Over the labels: a small picture of its own, in place of what is there. */
export interface HoverPatch {
  key: string;
  /** whole pixels */
  box: Box;
  /** draws in the picture's coordinates */
  paint(ctx: CanvasRenderingContext2D): void;
}

export interface HoverLook {
  under: HoverShape[];
  over: HoverPatch[];
}

export const NO_HOVER: HoverLook = { under: [], over: [] };

export const cssOf = (c: RGBA, alpha = 1): string => `rgb(${Math.round(c[0] * 255)} ${Math.round(c[1] * 255)} ${Math.round(c[2] * 255)} / ${+(c[3] * alpha).toFixed(4)})`;

/** An outline as an SVG path. */
export class SvgPath implements PathSink {
  private readonly out: string[] = [];
  private started = false;

  private to(op: string, x: number, y: number): void {
    this.out.push(`${op}${+x.toFixed(2)} ${+y.toFixed(2)}`);
    this.started = true;
  }
  moveTo(x: number, y: number): void {
    this.to("M", x, y);
  }
  lineTo(x: number, y: number): void {
    this.to(this.started ? "L" : "M", x, y);
  }
  arc(x: number, y: number, r: number, a: number, b: number, ccw = false): void {
    const turn = 2 * Math.PI;
    const raw = ccw ? a - b : b - a;
    const sweep = raw >= turn ? turn : ((raw % turn) + turn) % turn;
    this.lineTo(x + r * Math.cos(a), y + r * Math.sin(a));
    // in halves: an arc of a whole turn ends where it begins, and is none
    for (const k of [0.5, 1]) {
      const at = a + (ccw ? -1 : 1) * sweep * k;
      this.out.push(`A${+r.toFixed(2)} ${+r.toFixed(2)} 0 0 ${ccw ? 0 : 1} ${+(x + r * Math.cos(at)).toFixed(2)} ${+(y + r * Math.sin(at)).toFixed(2)}`);
    }
  }
  closePath(): void {
    this.out.push("Z");
    this.started = false;
  }
  rect(x: number, y: number, w: number, h: number): void {
    this.moveTo(x, y);
    this.lineTo(x + w, y);
    this.lineTo(x + w, y + h);
    this.lineTo(x, y + h);
    this.closePath();
  }
  toString(): string {
    return this.out.join("");
  }
}

const SVG = "http://www.w3.org/2000/svg";

/** The line around a block, in eight pieces that are layers of their own: four edges of one colour and
 *  four corners that are always the same. To another block they are only moved and stretched, which
 *  the compositor does; one box with a border would be drawn again for every block. */
function frameOf(): HTMLElement {
  const el = document.createElement("div");
  el.className = "hover-frame";
  for (let i = 0; i < 8; i++) el.append(document.createElement("i"));
  return el;
}
function placeFrame(el: HTMLElement, { box: b, radius = 0, line }: HoverShape, dpr: number): void {
  const w = Math.max(1, line!.width);
  const r = Math.max(w, Math.round(Math.min(radius, b.w / 2, b.h / 2)));
  const px = (v: number) => `${v / dpr}px`;
  const put = (i: number, x: number, y: number, width: number, height: number, more: Partial<CSSStyleDeclaration>) =>
    Object.assign((el.children[i] as HTMLElement).style, { transform: `translate(${px(x)}, ${px(y)})`, width: px(Math.max(0, width)), height: px(Math.max(0, height)), ...more });
  const [x1, y1] = [b.x + b.w, b.y + b.h];
  const edge = { background: line!.color };
  put(0, b.x + r, b.y, b.w - 2 * r, w, edge);
  put(1, x1 - w, b.y + r, w, b.h - 2 * r, edge);
  put(2, b.x + r, y1 - w, b.w - 2 * r, w, edge);
  put(3, b.x, b.y + r, w, b.h - 2 * r, edge);
  // (a border is rounded down to whole pixels: not to one less because of the last digit)
  const side = `${(w + 0.01) / dpr}px solid ${line!.color}`;
  put(4, b.x, b.y, r, r, { borderTop: side, borderLeft: side, borderTopLeftRadius: px(r) });
  put(5, x1 - r, b.y, r, r, { borderTop: side, borderRight: side, borderTopRightRadius: px(r) });
  put(6, x1 - r, y1 - r, r, r, { borderBottom: side, borderRight: side, borderBottomRightRadius: px(r) });
  put(7, b.x, y1 - r, r, r, { borderBottom: side, borderLeft: side, borderBottomLeftRadius: px(r) });
}

/** The elements of a look, in two layers of the host. */
export class HoverView {
  private readonly shapes = new Map<string, { el: HTMLElement | SVGSVGElement; as: string }>();
  private readonly patches = new Map<string, HTMLCanvasElement>();
  /** canvases to use again: one is made and thrown away for every row otherwise */
  private readonly spare: HTMLCanvasElement[] = [];

  constructor(
    private readonly under: HTMLElement,
    private readonly over: HTMLElement,
  ) {}

  show(look: HoverLook, dpr: number): void {
    const px = (v: number) => `${v / dpr}px`;
    const shapes = new Set(look.under.map((s) => s.key));
    for (const [key, { el }] of this.shapes) if (!shapes.has(key)) (el.remove(), this.shapes.delete(key));
    for (const s of look.under) {
      const as = JSON.stringify(s);
      const was = this.shapes.get(s.key);
      if (was?.as === as) continue;
      if (s.line && !s.path) {
        const el = (was?.el as HTMLElement | undefined) ?? this.under.appendChild(frameOf());
        placeFrame(el, s, dpr);
        this.shapes.set(s.key, { el, as });
        continue;
      }
      const kind = s.path ? "svg" : "div";
      let el = was?.el;
      if (!el || el.tagName.toLowerCase() !== kind) {
        el?.remove();
        el = s.path ? document.createElementNS(SVG, "svg") : document.createElement("div");
        this.under.append(el);
      }
      Object.assign(el.style, { left: px(s.box.x), top: px(s.box.y), width: px(s.box.w), height: px(s.box.h) });
      if (s.path) {
        const path = el.firstElementChild ?? el.appendChild(document.createElementNS(SVG, "path"));
        el.setAttribute("viewBox", `${s.box.x} ${s.box.y} ${s.box.w} ${s.box.h}`);
        for (const [k, v] of [["d", s.path], ["fill", s.fill ?? "none"], ["stroke", s.line?.color ?? "none"], ["stroke-width", String(s.line?.width ?? 0)]] as const) path.setAttribute(k, v);
      } else {
        Object.assign(el.style, { borderRadius: px(s.radius ?? 0), background: s.fill ?? "none" });
      }
      this.shapes.set(s.key, { el, as });
    }
    const patches = new Set(look.over.map((p) => p.key));
    for (const [key, c] of this.patches) if (!patches.has(key)) (c.remove(), this.patches.delete(key), this.spare.push(c));
    for (const p of look.over) {
      if (this.patches.has(p.key) || !(p.box.w > 0 && p.box.h > 0)) continue;
      const c = this.spare.pop() ?? document.createElement("canvas");
      // (setting the size clears it)
      c.width = p.box.w;
      c.height = p.box.h;
      Object.assign(c.style, { left: px(p.box.x), top: px(p.box.y), width: px(p.box.w), height: px(p.box.h) });
      // (in the page first: text is set by the page's rules only there, as on the label layer)
      this.over.append(c);
      this.patches.set(p.key, c);
      const ctx = c.getContext("2d");
      if (!ctx) continue;
      ctx.setTransform(1, 0, 0, 1, -p.box.x, -p.box.y);
      p.paint(ctx);
    }
  }

  /** Another picture, or none: nothing of the last one stays. */
  clear(): void {
    for (const { el } of this.shapes.values()) el.remove();
    for (const c of [...this.patches.values(), ...this.spare]) {
      c.remove();
      c.width = c.height = 0; // its memory goes now, not with the next collection
    }
    this.shapes.clear();
    this.patches.clear();
    this.spare.length = 0;
  }
}
