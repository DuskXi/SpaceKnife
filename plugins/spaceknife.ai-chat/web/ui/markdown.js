// The elements of an answer's Markdown (core/markdown.js). While it streams only the blocks that
// changed are made anew, so a selection further up stays.

import { winding } from "../core/paths.js";
import { blocks, inlines } from "../core/markdown.js";
import { lineOf, numbersOf, placesIn } from "../core/numbers.js";
import { t } from "../core/i18n.js";
import { h, pathLink, straight, visible } from "./dom.js";
import { traced } from "./trace.js";

/** What SpaceKnife itself says of a path that the answer calls ready to go. */
export function opinion({ what, cleanup }) {
  if (cleanup === "unchecked") return t("没能向 SpaceKnife 核对，能不能删只是模型的看法");
  if (!what) return t("SpaceKnife 不认得这是什么，能不能删只是模型的看法");
  return cleanup === "keep" ? t("SpaceKnife 认得这是「{what}」，建议保留", { what: visible(what) }) : t("SpaceKnife 认得这是「{what}」，建议先看过里面再决定", { what: visible(what) });
}

/** The sign for it; `tip`: with the words, for the one beside a path. */
export function sign(u, tip) {
  const words = tip && opinion(u);
  return h("span", { class: `unsure ${u.cleanup === "keep" ? "keep" : ""}`, ...(tip ? { role: "img", title: words, "aria-label": words } : { "aria-hidden": "true" }) }, u.what ? "!" : "?");
}

/** The sign beside a number that is not the program's: `est`, only estimated; else nobody checked it
 *  (core/numbers.js). */
export function numberSign(kind) {
  const words = kind === "est" ? t("这是模型估的，不是扫描得来的") : kind === "maybe" ? t("这个合计可能多算或少算，说不清") : t("这个数是模型自己写的，没有和扫描核对上");
  return h("span", { class: "unsure number", role: "img", title: words, "aria-label": words }, kind === "unknown" ? "?" : "≈");
}

/** @param links `{ at(text, i), resolve(text), open(path), chart(title) }`: known paths, and what a click on one
 *  does; the chart of that title, to stand there */
export class Markdown {
  constructor(links) {
    this.links = links;
    /** path → why it gets a mark (doubt.js) */
    this.unsure = new Map();
    /** number as it is written → why it gets one (numbers.js) */
    this.numbers = {};
    this.signs = new Map();
    this.element = h("div", { class: "md" });
    this.shown = [];
  }

  update(text) {
    const now = blocks(text);
    let same = 0;
    // (a block's kind can change with what follows, its source then does too)
    while (same < now.length && same < this.shown.length && now[same].source === this.shown[same].source && now[same].type === this.shown[same].type) same++;
    while (this.element.childNodes.length > same) this.element.lastChild.remove();
    this.element.append(...now.slice(same).map((b) => this.block(b)));
    this.shown = now;
  }

  /** As [update], also what did not change: paths became known since. */
  again(text) {
    this.shown = [];
    this.update(text);
  }

  block(b) {
    switch (b.type) {
      case "h":
        return h(`h${Math.min(6, b.level + 2)}`, null, this.line(b.text));
      case "code":
        // one path alone in a block of code is still a path
        return h("pre", { tabindex: "0" }, this.links.resolve(b.text.trim()) ? this.path(b.text.trim()) : h("code", { "data-lang": b.lang || null }, straight(b.text)));
      case "quote":
        return h("blockquote", null, b.blocks.map((x) => this.block(x)));
      case "hr":
        return h("hr");
      case "table":
        return h(
          "div",
          { class: "table", tabindex: "0", role: "region", "aria-label": t("表格") },
          h("table", null, h("thead", null, h("tr", null, b.head.map((c, i) => h("th", { "data-align": b.align[i] || null }, this.line(c))))), h("tbody", null, b.rows.map((r) => h("tr", null, r.map((c, i) => h("td", { "data-align": b.align[i] || null }, this.line(c))))))),
        );
      case "list":
        return h(b.ordered ? "ol" : "ul", { start: b.ordered && b.start !== 1 ? b.start : null }, b.items.map((it) => this.item(it)));
      default: {
        // `![its title](chart)`: models put a chart where it belongs that way
        const [one, ...more] = inlines(b.text, this.links.at);
        if (one?.image !== undefined && !more.length && !/^[a-z][a-z0-9+.-]+:/i.test(one.url)) {
          const chart = this.links.chart?.(one.image);
          if (chart || /chart/i.test(one.url)) return h("div", { class: "slot" }, chart);
        }
        // the same in brackets of any kind: `{{chart: its title}}`
        const [, title] = /^[[{(<【]{1,2}\s*(?:chart|\u56fe\u8868?)\s*[:：]\s*([^\n]{1,200}?)\s*[\]})>】]{1,2}$/i.exec(b.text.trim()) ?? [];
        const chart = title && this.links.chart?.(title, true);
        return chart ? h("div", { class: "slot" }, chart) : h("p", null, this.line(b.text));
      }
    }
  }

  item(it) {
    const task = it.done === undefined ? null : h("input", { type: "checkbox", checked: it.done, disabled: true });
    // an item of one paragraph is a line, not a paragraph in a list
    const [first, ...rest] = it.blocks;
    const kids = first?.type === "p" ? [this.line(first.text), rest.map((x) => this.block(x))] : it.blocks.map((x) => this.block(x));
    return h("li", { class: task && "task" }, task, kids);
  }

  line(text) {
    const list = inlines(text, this.links.at);
    this.signs = this.signsOf(list);
    return this.kids(list);
  }

  /** Where the numbers of a line that need a sign stand: inline → `[[from, to, why]]`. One that goes over several
   *  (`**900** GB`) has it at its end. They are found as in doubtful (core/numbers.js), which gave the marks. */
  signsOf(list) {
    const out = new Map();
    if (!Object.keys(this.numbers).length) return out;
    const { text, parts } = lineOf(list, this.links.resolve);
    let [i, places] = [0, null];
    for (const n of numbersOf(text)) {
      if (!Object.hasOwn(this.numbers, n.said)) continue;
      const end = n.at + n.said.length;
      while (parts[i + 1]?.at < end) i++;
      const { x, at } = parts[i];
      if (!out.has(x)) out.set(x, ((places = placesIn(x.text)), []));
      out.get(x).push([places[Math.max(0, n.at - at)], places[end - at], this.numbers[n.said]]);
    }
    return out;
  }

  kids(list) {
    return list.map((x) => {
      switch (x.type) {
        case "text":
          return this.counted(x);
        case "br":
          return h("br");
        case "path":
          return this.path(x.text);
        case "code":
          return this.links.resolve(x.text) ? this.path(x.text) : h("code", null, this.counted(x));
        case "link": {
          // the program opens no addresses for a plugin: it is there to read and copy
          const kids = this.kids(x.kids);
          return x.kids.length === 1 && x.kids[0].text === x.url ? h("span", { class: "url" }, kids) : [...kids, x.url && h("span", { class: "url" }, ` (${x.url})`)];
        }
        default:
          return h({ strong: "strong", em: "em", del: "del" }[x.type], null, this.kids(x.kids));
      }
    });
  }

  /** A text with a sign beside every number in it that needs one. */
  counted(x) {
    const out = [];
    let done = 0;
    for (const [from, to, why] of this.signs.get(x) ?? []) {
      out.push(straight(x.text.slice(done, from)), h("span", { class: "nowrap" }, straight(x.text.slice(from, to)), numberSign(why)));
      done = to;
    }
    return [...out, straight(x.text.slice(done))].filter((k) => k !== "");
  }

  path(text) {
    const full = this.links.resolve(text) ?? text;
    if (winding(text)) text = full; // (`cache\\..\\..\\Documents`: what it is, not what it looks like)
    const link = pathLink(text, full === text ? t("在视图里定位") : `${t("在视图里定位")}\n${visible(full)}`, () => this.links.open(full));
    traced(link, () => (this.links.scan?.(full) ? { scan_id: this.links.scan(full), paths: [full] } : null));
    const mark = this.unsure.get(full);
    return mark ? [link, sign(mark, true)] : link;
  }
}
