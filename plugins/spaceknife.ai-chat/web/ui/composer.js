// Where the user writes, as one card: what goes with the question (the place they are at), the
// question, and below it the model, how full the context is, send and stop.

import { short, t } from "../core/i18n.js";
import { NEARLY } from "../core/context.js";
import { Menu } from "./menu.js";
import { added, NONE, unplaced, without } from "../core/quotes.js";
import { fill, h, icon, refill, ring, visible } from "./dom.js";
import { quoteTags } from "./quotes.js";
import { toolName } from "./tools.js";
import { partsView } from "./usage.js";

export class Composer {
  /** @param on `send(text, view, quotes)`, `stop()`, `reveal(path, scan)`, `models()`: what the model button offers (menu.js),
   *  `summarise()`, `placed(off)`: whether the place is sent along changed
   *  @param without whether it is off from the start */
  constructor(on, without) {
    this.on = on;
    this.box = h("textarea", { rows: "1", placeholder: t("问问这些空间…"), "aria-label": t("问题") });
    this.box.addEventListener("input", () => this.grow());
    this.box.addEventListener("keydown", (e) => {
      // (while an input method is choosing characters, Enter belongs to it)
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        this.send();
      }
    });
    this.quoted = h("div", { class: "quoted" });
    this.spot = h("div", { class: "place-row" });
    this.model = h("button", { type: "button", class: "model", title: t("换模型") });
    this.number = h("span", { class: "num" });
    this.circle = h("span", { class: "circle", "aria-hidden": "true" });
    this.made = h("div", { class: "fullness", hidden: true, role: "region", "aria-label": t("上下文里都是什么") });
    this.gauge = h("button", { type: "button", class: "gauge", hidden: true, "aria-expanded": "false", onclick: () => ((this.made.hidden = !this.made.hidden), this.usage(this.used, this.cost, this.busy)) }, this.number, this.circle);
    this.meter = h("span", { class: "meter" }, this.gauge);
    this.go = h("span");
    this.notices = h("div", { class: "notices", role: "status" });
    const row = h("div", { class: "row" }, this.model, this.meter, this.go);
    this.card = h("div", { class: "box" }, this.quoted, this.spot, this.box, row);
    // the whole card is where one writes
    this.card.addEventListener("mousedown", (e) => {
      if (e.target !== this.card && e.target !== row && e.target !== this.spot) return;
      e.preventDefault();
      this.box.focus();
    });
    this.menu = new Menu(this.model, () => on.models());
    this.element = h("form", { class: "composer", onsubmit: (e) => e.preventDefault() }, this.notices, this.made, this.card, this.menu.element);
    this.view = null;
    this.quotes = NONE;
    this.open = null;
    this.listed = false;
    this.without = !!without;
  }

  grow() {
    this.box.style.height = "auto";
    this.box.style.height = `${Math.min(200, this.box.scrollHeight)}px`;
  }

  send() {
    const text = this.box.value.trim();
    if (!text || !this.takes) return;
    this.on.send(text, this.place, this.going);
  }

  clear() {
    this.quote(null);
    this.box.value = "";
    this.grow();
  }

  focus() {
    this.box.focus();
  }

  /** Items of the map the user wants to ask about: they are added to those there; null: none any more.
   *  Unlike the place they are at, these go along whenever they stand here: the user put them there. */
  quote(event) {
    this.quotes = event ? added(this.quotes, event) : NONE;
    if (!event) this.listed = false;
    this.tags();
  }

  /** What of them goes along: not where the user is, when they said so. It is what the tags show, too. */
  get going() {
    return this.without ? unplaced(this.quotes) : this.quotes;
  }

  /** Which scans are open: what was quoted from another one can't be looked up any more, and it says so. */
  still(open) {
    this.open = open;
    this.tags();
  }

  tags() {
    const shown = this.going;
    const remove = (q) => {
      this.quotes = q ? without(this.quotes, this.quotes.items[shown.items.indexOf(q)]) : NONE;
      this.tags();
      this.box.focus();
    };
    const toggle = () => {
      this.listed = !this.listed;
      this.tags();
      this.quoted.querySelector("[aria-expanded]")?.focus();
    };
    fill(this.quoted, quoteTags(shown, { reveal: this.on.reveal, remove }, { open: this.listed, toggle, scans: this.open }));
    this.box.placeholder = this.quotes.items.length ? t("问问引用的这些…") : t("问问这些空间…");
  }

  /** What goes with a question now: where the user is, unless they said not to send it. */
  get place() {
    return this.without ? null : this.view;
  }

  /** `view`: where the user is (sk.context().scan). Whether it is sent stays as the user set it. */
  where(view = this.view) {
    this.view = view;
    // (nothing is open: an empty conversation offers what to scan)
    if (!view?.scan_id) return fill(this.spot);
    const place = view.selected || view.folder || t("整个扫描");
    const all = [place, view.filter && t("过滤：{filter}", { filter: view.filter })].filter(Boolean).map(visible);
    const turn = (off) => () => {
      this.without = off;
      this.tags();
      this.where();
      this.on.placed(off);
      this.spot.querySelector("button").focus();
    };
    const label = this.without ? t("提问时带上位置") : t("提问时不带位置");
    fill(
      this.spot,
      this.without
        ? h("button", { type: "button", class: "tag off", title: `${label}\n${all.join("\n")}`, "aria-label": label, onclick: turn(false) }, icon("plus", 12), t("带上正在看的位置"))
        : h(
            "span",
            { class: "tag", title: `${view.selected ? t("提问时带上选中的这一项") : t("提问时带上正在看的位置")}\n${all.join("\n")}` },
            icon(view.selected ? "target" : "folder", 12),
            h("span", { class: "end-of" }, h("bdi", { dir: "ltr" }, all[0])),
            all[1] && h("bdi", { class: "filter" }, all[1]),
            h("button", { type: "button", title: label, "aria-label": label, onclick: turn(true) }, icon("close", 12)),
          ),
    );
  }

  /** How full the context is: the ring, and what fills it, while it is open. Changed in place, several
   *  times a second while an answer comes. Returns the part that is full, 0 to 1. */
  usage(used, cost, busy) {
    const part = used?.limit ? Math.min(1, used.tokens / used.limit) : 0;
    const words = used ? [`${used.exact ? "" : "≈"}${short(used.tokens)} / ${short(used.limit)}`, cost].filter(Boolean).join(" · ") : "";
    const meaning = used ? (used.exact ? t("模型这次看了和写了多少，一共能装多少（token）") : t("估计的用量，一共能装多少（token）")) + (cost ? `\n${t("后面是这个对话到现在的花费，连同重新回答过的和压缩。")}` : "") : "";
    const there = used?.tokens > 0;
    this.gauge.hidden = !there;
    if (!there) return (this.made.hidden = true), part;
    this.gauge.className = `gauge ${part >= NEARLY ? "full" : ""} ${busy ? "busy" : ""}`;
    if (this.number.textContent !== words) this.number.textContent = words;
    this.gauge.title = used.parts ? `${meaning}\n${t("点开看都是些什么")}` : meaning;
    this.gauge.setAttribute("aria-label", `${meaning}${t("：")}${words}`);
    this.gauge.disabled = !used.parts;
    fill(this.circle, ring(part));
    this.used = used;
    if (!this.made.hidden) used.parts ? fill(this.made, partsView(used, toolName)) : (this.made.hidden = true);
    this.gauge.setAttribute("aria-expanded", String(!this.made.hidden));
    return part;
  }

  /** `s`: `{ busy, takes (the next question: also while the last answer is only being stored), model, used: { tokens, limit, exact }, cost, notices: [{ text, actions: [[label, run]] }] }` */
  state(s) {
    this.busy = s.busy;
    this.takes = s.takes;
    this.cost = s.cost;
    refill(this.model, s.model, () => [h("span", { class: "name" }, s.model || t("选模型")), icon("down", 12)]);
    refill(this.go, !!s.busy, () => (s.busy ? h("button", { type: "button", class: "send stop", title: t("停下（Esc）"), "aria-label": t("停下"), onclick: () => this.on.stop() }, icon("stop")) : h("button", { type: "button", class: "send", title: t("发送（Enter）"), "aria-label": t("发送"), onclick: () => this.send() }, icon("send"))));
    const part = this.usage(s.used, s.cost, s.busy);
    const all = [...s.notices];
    if (!s.busy && part >= NEARLY) all.push({ text: t("这个对话快装满了（{n}%）。压缩后，发给模型的是一份摘要，原来的内容你还看得到。", { n: Math.round(part * 100) }), actions: [[t("压缩"), () => this.on.summarise()]] });
    // (only when it changes: it is read out)
    const key = JSON.stringify(all);
    if (key === this.told) return;
    this.told = key;
    fill(this.notices, all.map((n) => h("div", { class: "notice" }, h("span", null, n.text), (n.actions ?? []).map(([label, run]) => h("button", { type: "button", class: "ghost", onclick: run }, label)))));
  }
}
