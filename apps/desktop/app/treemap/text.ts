// Canvas2D label layer: names, sizes, header text and tag markers drawn over the WebGL shapes.

import { themes } from "@design/tokens";

import { badgeText, type ChangeBadge } from "@/lib/diff";
import { accentHex, onAccentHex, palette } from "@/lib/theme";
import { BADGE_H, MINI } from "@/visual/changeBadge";
import type { AlsoText } from "@/visual/known";
import { drawLabelIcon } from "@/visual/places";
import { HIT_ROOT, type Shade } from "@/visual/types";

import type { TagItem, TextItem } from "./paint";

/** The small marks, from their middle, CSS px. */
const MINI_LINES: Record<ChangeBadge, readonly (readonly (readonly [number, number])[])[]> = {
  new: [[[-3, 0], [3, 0]], [[0, -3], [0, 3]]],
  deleted: [[[-2.5, -2.5], [2.5, 2.5]], [[2.5, -2.5], [-2.5, 2.5]]],
  away: [[[-2.6, 2.6], [2.6, -2.6]], [[-1, -2.6], [2.6, -2.6], [2.6, 1]]],
  here: [[[2.6, -2.6], [-2.6, 2.6]], [[1, 2.6], [-2.6, 2.6], [-2.6, -1]]],
};

export interface PreparedText extends TextItem {
  shown: string;
  subShown: string;
  subX: number;
  /** where `also` starts; null: there is no room for it */
  alsoX: number | null;
}

/** Truncate once per frame (UI-TM-17); animation frames reuse the result. */
export function prepareTexts(ctx: CanvasRenderingContext2D, items: TextItem[]): PreparedText[] {
  const out: PreparedText[] = [];
  for (const it of items) {
    if (it.maxWidth <= 4) continue;
    ctx.font = it.font;
    if (it.sub) {
      // a header: the size stays whole, the name gives way first (UI-TM-17)
      const nameW = ctx.measureText(it.text).width;
      ctx.font = it.sub.font;
      const subW = ctx.measureText(it.sub.text).width;
      const gap = 6 * (parseFloat(it.sub.font.split(" ")[1] ?? "10") / 10.5);
      ctx.font = it.font;
      let name = it.text;
      if (nameW + gap + subW > it.maxWidth) name = fit(ctx, it.text, Math.max(0, it.maxWidth - gap - subW));
      const nw = ctx.measureText(name).width;
      const showSub = name.length > 0 ? nw + gap + subW <= it.maxWidth : subW <= it.maxWidth;
      const subX = it.x + (name ? nw + gap : 0);
      out.push({ ...it, shown: name, subShown: showSub ? it.sub.text : "", subX, alsoX: showSub && name === it.text ? roomAfter(ctx, it, subX + subW) : null });
    } else {
      const shown = fit(ctx, it.text, it.maxWidth, it.least);
      out.push({ ...it, shown, subShown: "", subX: 0, alsoX: shown === it.text ? roomAfter(ctx, it, it.x + (shown ? ctx.measureText(shown).width : 0)) : null });
    }
  }
  return out;
}

/** Where `also` goes after a text that ends at `end`: all of it, or not at all. */
function roomAfter(ctx: CanvasRenderingContext2D, it: TextItem, end: number): number | null {
  if (!it.also) return null;
  ctx.font = it.also.font;
  const px = parseFloat(it.also.font.split(" ")[1] ?? "10");
  const x = end > it.x ? end + 0.75 * px : it.x;
  return x + ctx.measureText(it.also.text).width <= it.x + it.maxWidth ? x : null;
}

/** As much of the text as there is room for; nothing where that is fewer than `least` letters. */
export function fit(ctx: CanvasRenderingContext2D, text: string, max: number, least = 1): string {
  if (max <= 0) return "";
  if (ctx.measureText(text).width <= max) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(text.slice(0, mid) + "…").width <= max) lo = mid;
    else hi = mid - 1;
  }
  return lo >= least ? text.slice(0, lo) + "…" : "";
}

const TAG_NAMES = [null, "red", "yellow", "green", "blue"] as const;

export function drawTexts(ctx: CanvasRenderingContext2D, items: PreparedText[], alpha = 1, shade?: Shade): void {
  ctx.textBaseline = "alphabetic";
  for (const it of items) {
    if (!it.shown && !it.subShown && it.alsoX === null) continue;
    ctx.globalAlpha = it.alpha * alpha * (shade?.(it.row ?? HIT_ROOT) ?? 1);
    if (it.icon) drawLabelIcon(ctx, it.icon.icon, it.x + it.icon.dx, it.y + it.icon.dy, it.icon.size, it.icon.color);
    if (it.bar) drawBar(ctx, it.bar.color, it.x + it.bar.dx, it.y + it.bar.dy, it.bar.w, it.bar.h);
    if (it.shown) {
      ctx.font = it.font;
      ctx.fillStyle = it.color;
      ctx.fillText(it.shown, it.x, it.y);
    }
    if (it.sub && it.subShown) {
      ctx.font = it.sub.font;
      ctx.fillStyle = it.sub.color;
      ctx.fillText(it.subShown, it.subX, it.y);
    }
    if (it.also && it.alsoX !== null) drawAlso(ctx, it.also, it.alsoX, it.y);
  }
  ctx.globalAlpha = 1;
}

/** The short bar on a known place (visual/known.ts), its top-left corner at x, y. */
export function drawBar(ctx: CanvasRenderingContext2D, color: string, x: number, y: number, w: number, h: number): void {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, w / 2);
  ctx.fill();
}

/** What a known place is, in the colours of its light, or in one. */
function drawAlso(ctx: CanvasRenderingContext2D, a: AlsoText, x: number, y: number): void {
  ctx.font = a.font;
  if (a.inks) {
    const g = ctx.createLinearGradient(x, 0, x + Math.max(ctx.measureText(a.text).width, 5.5 * parseFloat(a.font.split(" ")[1] ?? "10")), 0);
    a.inks.forEach((c, i) => g.addColorStop(i / 2, c));
    ctx.fillStyle = g;
  } else ctx.fillStyle = a.color;
  ctx.fillText(a.text, x, y);
}

/** Tag markers (UI-TM-49): a 14 px dark base with a red ▲, yellow ■, green ● or blue ◆. The base is
 * dark in both themes, so the shapes on it keep the dark theme's tag colours (the light theme's are
 * darkened for light surfaces: the details panel, menus). */
export function drawTags(ctx: CanvasRenderingContext2D, tags: TagItem[], dpr: number, alpha = 1, shade?: Shade): void {
  const C = palette().color;
  const shapes = themes.dark.color.tag;
  for (const tag of tags) {
    const s = dpr;
    ctx.globalAlpha = tag.alpha * alpha * (shade?.(tag.row ?? HIT_ROOT) ?? 1);
    if (tag.badge) {
      drawBadge(ctx, tag, s);
      continue;
    }
    ctx.fillStyle = C.tag.base;
    ctx.beginPath();
    ctx.roundRect(tag.x, tag.y, 14 * s, 14 * s, 4 * s);
    ctx.fill();
    const name = TAG_NAMES[tag.tag];
    ctx.fillStyle = name ? shapes[name] : "#fff";
    const cx = tag.x + 7 * s;
    const cy = tag.y + 7 * s;
    ctx.beginPath();
    if (tag.tag === 1) {
      ctx.moveTo(cx, cy - 4.5 * s);
      ctx.lineTo(cx + 4.5 * s, cy + 3.5 * s);
      ctx.lineTo(cx - 4.5 * s, cy + 3.5 * s);
    } else if (tag.tag === 2) ctx.roundRect(cx - 4 * s, cy - 4 * s, 8 * s, 8 * s, s);
    else if (tag.tag === 3) ctx.arc(cx, cy, 4 * s, 0, Math.PI * 2);
    else {
      ctx.moveTo(cx, cy - 4.95 * s);
      ctx.lineTo(cx + 4.95 * s, cy);
      ctx.lineTo(cx, cy + 4.95 * s);
      ctx.lineTo(cx - 4.95 * s, cy);
    }
    ctx.closePath();
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

/** 「新增」: a solid accent pill; 「已删除」 and 「搬走」, no longer there: an outlined neutral one;
 * 「搬来」: solid in the ink the other two are written in (UI-W6-16, UI-W6-44, W6 待定 7). */
function drawBadge(ctx: CanvasRenderingContext2D, tag: TagItem, s: number): void {
  const C = palette().color;
  const text = badgeText(tag.badge!);
  ctx.font = `600 ${10 * s}px "Geist", "Noto Sans SC", system-ui, sans-serif`;
  const w = tag.mini ? MINI * s : ctx.measureText(text).width + 10 * s;
  const h = (tag.mini ? MINI : BADGE_H) * s;
  const x = tag.right ? tag.x - w : tag.x;
  ctx.beginPath();
  ctx.roundRect(x, tag.y, w, h, (tag.mini ? 3 : 4) * s);
  if (tag.badge === "new") {
    ctx.fillStyle = accentHex();
    ctx.fill();
    ctx.fillStyle = onAccentHex();
  } else if (tag.badge === "here") {
    ctx.fillStyle = C.text.primary;
    ctx.fill();
    ctx.fillStyle = C.bg.panel;
  } else {
    ctx.fillStyle = palette().treemap.state.deletedBadgeBg;
    ctx.fill();
    ctx.lineWidth = s;
    ctx.strokeStyle = C.text.secondary;
    ctx.stroke();
    ctx.fillStyle = C.text.primary;
  }
  if (tag.mini) {
    // + new, × gone, ↗ moved away, ↙ moved here
    ctx.strokeStyle = ctx.fillStyle;
    ctx.lineWidth = 1.4 * s;
    ctx.beginPath();
    for (const line of MINI_LINES[tag.badge!]) line.forEach(([a, b], k) => ctx[k ? "lineTo" : "moveTo"](x + w / 2 + a * s, tag.y + h / 2 + b * s));
    ctx.stroke();
    return;
  }
  ctx.textBaseline = "middle";
  ctx.fillText(text, x + 5 * s, tag.y + h / 2 + 0.5 * s);
  ctx.textBaseline = "alphabetic";
}
