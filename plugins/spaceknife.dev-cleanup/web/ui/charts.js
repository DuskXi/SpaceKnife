// The charts: how much could be freed, which kinds take it, how long it lay untouched, size against age,
// and the largest projects. A click on a part filters the list; a click on a project shows its details.
// Nothing here ticks anything. Every number also stands in the list or in words beside the picture.

import { byKind, choose } from "../core/choose.js";
import { boxOf, byAge, dots, familyOf, inOrder, placeIn, roomOf } from "../core/figures.js";
import { size, t } from "../core/i18n.js";
import { fill, h, refill, visible } from "./dom.js";
import { shortName } from "./detail.js";

const HALF_A_YEAR = 180;
const LARGE = 2 ** 30;
const BARS = 8;
const KINDS = 7; // that have a line of their own, the rest is one
const DOTS = 1500;

/** A kind's colour: the hue of its tools, weaker for each further kind of the same. */
export const colourOf = (kind) => `color-mix(in oklab, var(--of-${familyOf(kind)}) ${[100, 66, 42][Math.min(2, placeIn(kind))]}%, var(--surface))`;
const swatch = (colour) => h("span", { class: "swatch", "aria-hidden": "true", style: `background:${colour}` });
const percent = (part) => (part > 0 && part < 0.01 ? "< 1%" : `${Math.round(part * 100)}%`);
const sum = (list) => list.reduce((n, x) => n + x.size, 0);

/** "1 个月", "半年": the ends of the stretches of time (core/figures.js). */
const AGE_NAMES = { 1: "1 天", 7: "1 周", 30: "1 个月", 90: "3 个月", 180: "半年", 365: "1 年", 730: "2 年", 1095: "3 年" };
/** How long, for a filter: `30 天`, or one of those names. */
export const daysText = (days) => (AGE_NAMES[days] ? t(AGE_NAMES[days]) : t("{n} 天", { n: Math.round(days) }));
export const rangeText = (from, to, text) => (from === 0 ? t("不到 {to}", { to: text(to) }) : to === Infinity ? t("{from} 以上", { from: text(from) }) : t("{from} 到 {to}", { from: text(from), to: text(to) })).replace(/(?<=\p{Script=Han}) (?=\p{Script=Han})/gu, "");

/** @param page what main.js gives: `projects()`, `items()` that are ticked, `filter`, `set(changes)` of it,
 *    `current()`, `show(project)`, `scan()`, `drive()`: the one it is on, `snapshot()`, `working()`
 *  → `box`; `draw()`: all of it anew; `selection()`: only what follows the ticks */
export function chartsView(page) {
  const cards = Object.fromEntries(["room", "kinds", "ages", "plot", "top"].map((name) => [name, h("section", { class: `card of-${name}` })]));
  const box = h("div", { class: "charts" }, Object.values(cards));
  let dragging = false;

  /** The projects as the filter lets them through, but for what a chart itself filters by. */
  const allBut = (changes) => choose(page.projects(), { ...page.filter, ...changes });
  const head = (title, text) => [h("h3", null, title), text && h("p", { class: "quiet" }, text)];
  const waiting = (name) => cards[name].firstChild?.className !== "skeleton wait" && fill(cards[name], h("div", { class: "skeleton wait", "aria-hidden": "true" }, h("span"), h("span")));

  // ---------------------------------------------------------------- how much could be freed

  const PARTS = { chosen: "勾着的", made: "列出来、没有勾的", rest: "这次扫描里别的", free: "空着的" };
  function drawRoom() {
    const all = sum(page.projects());
    const chosen = sum(page.items());
    const drive = page.drive();
    const { parts, whole, after } = roomOf({ all, chosen, scan: page.scan()?.size_on_disk ?? 0, drive });
    const share = (n) => (whole ? percent(n / whole) : "");
    const about = drive
      ? t(chosen ? "删掉并清空回收站以后 {drive} 约剩 {after}：程序上次看时还剩 {free}，共 {total}" : "{drive} 在程序上次看时还剩 {free}，共 {total}", { drive: visible(drive.path), after: size(after), free: size(drive.free), total: size(drive.total) })
      : chosen ? t("占这次扫描的 {share}；列出来的全部是 {all}", { all: size(all), share: share(chosen) }) : t("占这次扫描的 {share}", { share: share(all) });
    fill(cards.room, head(t(chosen ? "勾着的占多少" : "列出来的占多少")),
      h("p", { class: "big" }, h("strong", null, size(chosen || all)), h("span", { class: "quiet" }, about)),
      h("div", { class: "strip", "aria-hidden": "true" }, parts.map(([id, n]) => n > 0 && h("span", { class: id, style: `flex:${n} 1 0` }))),
      h("ul", { class: "legend" }, parts.map(([id, n]) => h("li", null, h("span", { class: `swatch ${id}`, "aria-hidden": "true" }), h("span", { class: "text" }, t(drive && id === "rest" ? "盘上别的" : PARTS[id])), h("span", { class: "number" }, size(n)), h("span", { class: "share" }, share(n))))),
      h("p", { class: "quiet" }, t("移到回收站还不会空出来，清空以后才会。和别处是同一份的文件（硬链接，pnpm、uv 会这样）腾不出这么多。")));
  }

  // ---------------------------------------------------------------- which kinds take it

  function drawKinds() {
    const kinds = byKind(allBut({ kind: "" }).flatMap((c) => c.items));
    const total = kinds.reduce((n, [, bytes]) => n + bytes, 0);
    const main = kinds.slice(0, KINDS);
    const rest = total - main.reduce((n, [, bytes]) => n + bytes, 0);
    const on = page.filter.kind;
    const toggle = (kind) => page.set({ kind: on === kind.id ? "" : kind.id });
    refill(cards.kinds, head(t("每一类占多少"), t("点一类就只看它，再点一次看全部")),
      h("div", { class: `strip pickable ${on ? "some" : ""}`, "aria-hidden": "true" }, inOrder(main).map(([kind, bytes]) => h("span", { class: on === kind.id && "on", title: `${shortName(kind)}  ${size(bytes)}`, style: `flex:${bytes} 1 0;background:${colourOf(kind)}`, onclick: () => toggle(kind) })), rest > 0 && h("span", { class: "rest", style: `flex:${rest} 1 0` })),
      h("ul", { class: "legend" }, main.map(([kind, bytes]) => h("li", null, h("button", { type: "button", "data-key": `kind/${kind.id}`, "aria-pressed": String(on === kind.id), onclick: () => toggle(kind) }, swatch(colourOf(kind)), h("span", { class: "text" }, shortName(kind)), h("span", { class: "number" }, size(bytes)), h("span", { class: "share" }, percent(bytes / total))))),
        rest > 0 && h("li", null, h("span", { class: "swatch rest", "aria-hidden": "true" }), h("span", { class: "text" }, t("其余 {n} 类", { n: kinds.length - main.length })), h("span", { class: "number" }, size(rest)), h("span", { class: "share" }, percent(rest / total)))));
  }

  // ---------------------------------------------------------------- how long it lay untouched

  function drawAges() {
    const { columns, unknown } = byAge(allBut({ idle: 0, until: Infinity }));
    const most = Math.max(1, ...columns.map((c) => c.size));
    const { idle, until } = page.filter;
    const some = idle > 0 || until !== Infinity;
    const isOn = (c) => some && c.from >= idle && c.to <= until;
    const notYet = page.projects().filter((p) => p.last === undefined).length;
    refill(cards.ages, head(t("多久没动"), t("源码、产物、所在仓库里最近一次写入。点一段就只看那一段")),
      h("div", { class: `columns ${some ? "some" : ""}` }, columns.map((c) => {
        const name = rangeText(c.from, c.to, daysText);
        const only = idle === c.from && until === c.to;
        return h("button", { type: "button", "data-key": `age/${c.from}`, class: isOn(c) && "on", "aria-pressed": String(only), disabled: !c.n && !only, title: t("{range}：{n} 个项目，{size}", { range: name, n: c.n, size: size(c.size) }), "aria-label": t("{range}：{n} 个项目，{size}", { range: name, n: c.n, size: size(c.size) }), onclick: () => page.set(only ? { idle: 0, until: Infinity } : { idle: c.from, until: c.to }) },
          h("span", { class: "number" }, c.n ? size(c.size) : ""), h("span", { class: "column", style: `height:${(100 * c.size) / most}%` }));
      })),
      h("div", { class: "edges", "aria-hidden": "true" }, columns.slice(0, -1).map((c) => h("span", null, daysText(c.to)))),
      notYet > 0 && page.working() ? h("p", { class: "quiet" }, t("还有 {n} 个项目正在查日期", { n: notYet })) : unknown > 0 && h("p", { class: "quiet" }, t("有 {n} 个项目看不出来，不在图上", { n: unknown })));
  }

  // ---------------------------------------------------------------- size against age

  const X = [1, 7, 30, 180, 365, 1095];
  const Y = [1 << 20, 10 << 20, 100 << 20, 2 ** 30, 10 * 2 ** 30, 100 * 2 ** 30, 2 ** 40];
  let spots = []; // { e, p } of the dots

  function drawPlot() {
    if (dragging) return;
    const all = allBut({ idle: 0, until: Infinity, size: 0, most: Infinity });
    const figure = dots(all.slice(0, DOTS));
    const passed = new Set(choose(page.projects(), page.filter).map((c) => c.project));
    const { x, y } = figure;
    const tip = h("div", { class: "tip", hidden: true });
    const frame = h("div", { class: "drawn", hidden: true });
    spots = figure.dots.map(({ c, x: left, y: up }) => ({ p: c.project, c, left, up, e: h("span", { class: `dot ${passed.has(c.project) ? "" : "out"}`, style: `left:${(100 * left).toFixed(2)}%;bottom:${(100 * up).toFixed(2)}%` }) }));
    const area = h("div", { class: "area" },
      x.at(HALF_A_YEAR) < 1 && h("div", { class: "corner", style: `left:${100 * x.at(HALF_A_YEAR)}%;bottom:${100 * y.at(LARGE)}%` }, h("span", null, t("又大又久没动"))),
      X.filter((v) => v < x.to).map((v) => h("i", { class: "v", style: `left:${100 * x.at(v)}%` })),
      Y.filter((v) => v > y.from && v < y.to).map((v) => h("i", { class: "h", style: `bottom:${100 * y.at(v)}%` })),
      spots.map((s) => s.e), frame, tip);
    const { idle, until, size: least, most } = page.filter;
    if (idle || until !== Infinity || least || most !== Infinity) {
      frame.hidden = false;
      place(frame, [idle ? x.at(idle) : 0, until === Infinity ? 1 : x.at(until)], [least ? y.at(least) : 0, most === Infinity ? 1 : y.at(most)]);
    }
    use(area, frame, tip, figure);
    const big = choose(page.projects(), { ...page.filter, idle: HALF_A_YEAR, until: Infinity, size: LARGE, most: Infinity });
    const only = idle === HALF_A_YEAR && until === Infinity && least === LARGE && most === Infinity;
    refill(cards.plot, head(t("大小和多久没动"), t("一个点是一个项目。拖一个框只看框住的，点一个点看它的详情；都不会替你勾")),
      h("div", { class: "plot", role: "img", "aria-label": t("大小和多久没动的散点图，列表里有同样的数") },
        h("div", { class: "y" }, Y.filter((v) => v > y.from && v < y.to).map((v) => h("span", { style: `bottom:${100 * y.at(v)}%` }, size(v)))),
        area,
        h("div", { class: "x" }, X.filter((v) => v < x.to).map((v) => h("span", { style: `left:${100 * x.at(v)}%` }, daysText(v))))),
      h("button", { type: "button", class: "ghost", "data-key": "large and old", "aria-pressed": String(only), disabled: !big.length && !only, onclick: () => page.set(only ? { idle: 0, size: 0 } : { idle: HALF_A_YEAR, until: Infinity, size: LARGE, most: Infinity }) }, only ? t("看全部") : t("只看半年没动、1 GB 以上的（{n} 个）", { n: big.length })));
    selection();
  }

  const place = (frame, [left, right], [bottom, top]) => (frame.style.cssText = `left:${100 * left}%;right:${100 * (1 - right)}%;bottom:${100 * bottom}%;top:${100 * (1 - top)}%`);

  /** The pointer on the plot: a box, a dot, or only looking. */
  function use(area, frame, tip, figure) {
    let from = null;
    const at = (e) => {
      const r = area.getBoundingClientRect();
      const clamp = (n) => Math.min(1, Math.max(0, n));
      return [clamp((e.clientX - r.left) / r.width), clamp((r.bottom - e.clientY) / r.height), r];
    };
    const nearest = (e) => {
      const [x, y, r] = at(e);
      let best = null;
      for (const s of spots) {
        const d = Math.hypot((s.left - x) * r.width, (s.up - y) * r.height);
        if (d < 12 && d < (best?.d ?? 99)) best = { s, d };
      }
      return best?.s ?? null;
    };
    const look = (e) => {
      const s = nearest(e);
      tip.hidden = !s;
      if (!s) return;
      fill(tip, h("strong", null, visible(s.c.project.name)), h("span", null, `${size(s.c.size)} · ${t("{days} 没动", { days: daysText(Math.max(1, Math.round(figure.x.value(s.left)))) })}`));
      tip.style.cssText = `${s.left > 0.5 ? `right:${100 * (1 - s.left)}%` : `left:${100 * s.left}%`};${s.up > 0.7 ? `top:${100 * (1 - s.up)}%;margin-top:10px` : `bottom:${100 * s.up}%;margin-bottom:10px`}`;
    };
    area.addEventListener("pointerdown", (e) => {
      if (e.button) return;
      from = at(e);
      area.setPointerCapture(e.pointerId);
    });
    area.addEventListener("pointermove", (e) => {
      if (!from) return look(e);
      const to = at(e);
      if (!dragging && Math.hypot((to[0] - from[0]) * to[2].width, (to[1] - from[1]) * to[2].height) < 5) return;
      dragging = true;
      tip.hidden = true;
      frame.hidden = false;
      place(frame, [from[0], to[0]].sort((a, b) => a - b), [from[1], to[1]].sort((a, b) => a - b));
    });
    const over = (e) => {
      const [start, drawn] = [from, dragging];
      from = null;
      dragging = false;
      if (!start) return;
      if (e.type === "pointercancel") return drawPlot();
      const to = at(e);
      if (drawn) return page.set(boxOf(figure, [start[0], to[0]].sort((a, b) => a - b), [start[1], to[1]].sort((a, b) => a - b)));
      const s = nearest(e);
      if (s) page.show(s.p);
      else page.set({ idle: 0, until: Infinity, size: 0, most: Infinity });
    };
    area.addEventListener("pointerup", over);
    area.addEventListener("pointercancel", over);
    area.addEventListener("pointerleave", () => (tip.hidden = true));
  }

  // ---------------------------------------------------------------- the largest projects

  function drawTop() {
    const all = choose(page.projects(), { ...page.filter, sort: "size" }).slice(0, BARS);
    refill(cards.top, head(t("占得最多的项目"), t("颜色和上面的类别一样，点一条看它的详情")),
      h("ul", { class: "bars", style: `--most:${all[0]?.size ?? 1}` }, all.map((c) => h("li", null, h("button", { type: "button", "data-key": `top/${c.project.path}`, onclick: () => page.show(c.project) },
        h("span", { class: "text", title: visible(c.project.name) }, visible(c.project.name)),
        h("span", { class: "stack", "aria-hidden": "true" }, h("span", { class: "strip", style: `--n:${c.size}` }, inOrder(byKind(c.items)).map(([kind, bytes]) => h("span", { title: `${shortName(kind)}  ${size(bytes)}`, style: `flex:${bytes} 1 0;background:${colourOf(kind)}` })))),
        h("span", { class: "number" }, size(c.size)))))));
  }

  function selection() {
    if (!page.projects().length) return;
    drawRoom();
    const ticked = new Set(page.items().map((i) => i.path));
    for (const s of spots) {
      s.e.classList.toggle("ticked", s.p.items.some((i) => ticked.has(i.path)));
      s.e.classList.toggle("current", s.p === page.current());
    }
  }

  return {
    box,
    selection,
    draw() {
      if (dragging) return;
      const some = page.projects().length > 0;
      box.hidden = !some && !page.working();
      // (a snapshot doesn't say when it was made: how long ago something was then is not known)
      const timeless = page.snapshot();
      cards.ages.hidden = cards.plot.hidden = timeless;
      if (!some) return Object.keys(cards).forEach(waiting);
      for (const f of timeless ? [drawKinds, drawTop] : [drawKinds, drawAges, drawPlot, drawTop]) f();
    },
  };
}
