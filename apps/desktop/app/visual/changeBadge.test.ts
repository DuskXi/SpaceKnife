// Where the badge of what changed goes (changeBadge.ts): never on the name or the size, always in the
// block; smaller where there is little room.

import { describe, expect, it } from "vitest";

import type { ChangeBadge } from "@/lib/diff";
import type { TextItem } from "@/treemap/paint";

import { BADGE_H, badgeInBlock, badgeInSector, MINI, type Turned } from "./changeBadge";

const KINDS: ChangeBadge[] = ["new", "deleted", "away", "here"];
const WIDTH = { new: 30, deleted: 40, away: 30, here: 30 };
/** as wide as the bundled fonts are, or a little more */
const wide = (s: string, px: number) => [...s].reduce((w, c) => w + (c > "\u2e7f" ? 1 : 0.6) * px, 0);
const line = (x: number, y: number, text: string, px: number, maxWidth: number) => ({ x, y, text, font: `400 ${px}px Mono`, maxWidth, color: "", alpha: 1 }) as TextItem;

describe("in a block or a bar", () => {
  /** the name and the size as the treemap and the flame graph write them */
  const words = (w: number, name: string, big = false, scale = 1): TextItem[] => {
    const [fs, top, below] = big ? [13, 6, 16] : [11, 4, 14];
    const y = top * scale + fs * scale * 0.92;
    return [line(6, y, name, fs * scale, w - 11), line(6, y + below * scale, "+30.0 MB", (big ? 11.5 : 10.5) * scale, w - 11)];
  };
  const put = (w: number, h: number, name = "alpha", kind: ChangeBadge = "here", big = false) => badgeInBlock({ x: 0, y: 0, w, h }, words(w, name, big), false, kind, 1);

  it("is below the words, else after the size, else a small mark, else none", () => {
    expect(put(200, 80)).toEqual({ x: 6, y: 59 });
    const bar = put(200, 47)!;
    expect(bar.mini).toBeUndefined();
    expect([bar.x > 6 + wide("+30.0 MB", 10.5), bar.y > 14, bar.y + BADGE_H < 44]).toEqual([true, true, true]);
    expect(put(80, 47)).toEqual({ x: 6, y: 31, mini: true });
    expect(put(72, 40)).toBeNull();
    // nothing is written there: the corner
    expect(badgeInBlock({ x: 10, y: 20, w: 100, h: 50 }, [], false, "new", 1)).toEqual({ x: 16, y: 49 });
  });

  it("lies on nothing that is written, whatever the size", () => {
    const wrong: string[] = [];
    for (const dpr of [1, 1.25, 2])
      for (const scale of [1, 1.25])
        for (const kind of KINDS)
          for (const name of ["a", "alpha", "2026-08 青海自驾 第二天.mp4"])
            for (let w = 70; w < 320; w += 7)
              for (let h = 40; h < 90; h += 3) {
                const lines = words(w, name, h > 60, scale).map((l) => ({ ...l, x: l.x * dpr, y: l.y * dpr, maxWidth: l.maxWidth * dpr, font: l.font.replace(/[\d.]+px/, (m) => `${parseFloat(m) * dpr}px`) }));
                const p = badgeInBlock({ x: 0, y: 0, w: w * dpr, h: h * dpr }, lines, true, kind, dpr);
                if (!p) continue;
                const [bw, bh] = p.mini ? [MINI, MINI] : [WIDTH[kind], BADGE_H];
                const [x1, y1] = [p.x / dpr + bw, p.y / dpr + bh];
                const what = `${w}×${h} ${name} ${kind} ${JSON.stringify(p)}`;
                if (!(p.x >= 0 && p.y >= 0 && x1 <= w && y1 <= h)) wrong.push(`out of ${what}`);
                for (const l of lines) {
                  const px = parseFloat(/([\d.]+)px/.exec(l.font)![1]!) / dpr;
                  const right = l.x / dpr + Math.min(l.maxWidth / dpr, wide(l.text, px));
                  const free = p.x / dpr >= right || p.y / dpr >= l.y / dpr + 0.1 * px || y1 <= l.y / dpr - 0.75 * px;
                  if (!free) wrong.push(`${l.text} in ${what}`);
                }
                // nor on the tag marker
                if (!(x1 <= w - 18 || p.y / dpr >= 18)) wrong.push(`the tag in ${what}`);
              }
    expect(wrong).toEqual([]);
  });
});

describe("in a sector", () => {
  const [cx, cy] = [500, 500];
  const at = (r: number, t: number) => ({ x: cx + r * Math.sin(t * 2 * Math.PI), y: cy - r * Math.cos(t * 2 * Math.PI) });
  /** along the ring, or out from the middle, as flamePolar/labels.ts turns them */
  const label = (r0: number, r1: number, t0: number, t1: number, radial: boolean): Turned => {
    const mid = (t0 + t1) / 2;
    const th = mid * 2 * Math.PI;
    if (radial) {
      const right = th < Math.PI;
      return { ...at(r0 + 4, mid), rot: right ? th - Math.PI / 2 : th - (3 * Math.PI) / 2, align: right ? "left" : "right", maxWidth: r1 - r0 - 8, lines: [{ text: "film1-long-name.mkv", font: "600 10.5px UI", dy: 3.8 }] };
    }
    const rot = th <= Math.PI / 2 ? th : th < (3 * Math.PI) / 2 ? th - Math.PI : th - 2 * Math.PI;
    return { ...at((r0 + r1) / 2, mid), rot, align: "center", maxWidth: Math.max(20, (t1 - t0) * 2 * Math.PI * r0 - 12), lines: [{ text: "alpha", font: "600 11px UI", dy: -3 }, { text: "+30.0 MB", font: "400 10.5px Mono", dy: 10.8 }] };
  };

  it("lies on none of the words, and in the sector or on its outer arc", () => {
    let [full, mini, edge] = [0, 0, 0];
    const wrong: string[] = [];
    for (const [r0, r1] of [[100, 146], [146, 204], [200, 300]] as const)
      for (const span of [0.08, 0.12, 0.3, 0.7])
        for (let from = 0; from < 1; from += 0.037)
          for (const radial of [false, true]) {
            const s = { cx, cy, r0, r1, t0: from, t1: from + span, gap: 2 };
            const l = label(r0, r1, s.t0, s.t1, radial);
            const p = badgeInSector(s, l, "here", 1);
            if (!p) continue;
            const [w, h] = p.mini ? [MINI, MINI] : [WIDTH.here, BADGE_H];
            // points of the words, as they are turned
            const wd = Math.min(l.maxWidth, Math.max(...l.lines.map((x) => wide(x.text, parseFloat(/([\d.]+)px/.exec(x.font)![1]!)))));
            const x0 = l.align === "center" ? -wd / 2 : l.align === "left" ? 0 : -wd;
            for (const x of l.lines)
              for (let i = 0; i <= 20; i++)
                for (const v of [x.dy - 7, x.dy - 3, x.dy]) {
                  const u = x0 + (wd * i) / 20;
                  const q = { x: l.x + u * Math.cos(l.rot) - v * Math.sin(l.rot), y: l.y + u * Math.sin(l.rot) + v * Math.cos(l.rot) };
                  if (q.x > p.x && q.x < p.x + w && q.y > p.y && q.y < p.y + h) wrong.push(`words: ${r0}–${r1} ${from.toFixed(3)}+${span} ${radial}`);
                }
            const mid = Math.hypot(p.x + w / 2 - cx, p.y + h / 2 - cy);
            if (Math.abs(mid - r1) < 0.01) edge++;
            else {
              for (const [x, y] of [[0, 0], [w, 0], [0, h], [w, h]] as const) {
                const r = Math.hypot(p.x + x - cx, p.y + y - cy);
                if (!(r > r0 && r < r1)) wrong.push(`out of it: ${r0}–${r1} ${from.toFixed(3)}+${span} ${radial}`);
              }
              if (p.mini) mini++;
              else full++;
            }
          }
    expect(wrong).toEqual([]);
    // each of them happens, and the words of it most of the time
    expect([full > mini, mini > 0]).toEqual([true, true]);
    expect(full + mini + edge).toBeGreaterThan(600);
  });
});
