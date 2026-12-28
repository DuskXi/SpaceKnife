// Where the user writes: the question, what goes with it (the place they are at), the model, how
// full the context is, send and stop.

import { short, t } from "../core/i18n.js";
import { NEARLY } from "../core/context.js";
import { fill, h, icon, iconButton, visible } from "./dom.js";

export class Composer {
  /** @param on `send(text, view)`, `stop()`, `model()`, `summarise()`, `placed()`: what is sent along changed */
  constructor(on) {
    this.on = on;
    this.box = h("textarea", { class: "field", rows: "1", placeholder: t("问问这些空间…"), "aria-label": t("问题") });
    this.box.addEventListener("input", () => this.grow());
    this.box.addEventListener("keydown", (e) => {
      // (while an input method is choosing characters, Enter belongs to it)
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        this.send();
      }
    });
    this.spot = h("div", { class: "place-row" });
    this.model = h("button", { type: "button", class: "model", title: t("选模型"), onclick: () => on.model() });
    this.meter = h("div", { class: "meter" });
    this.go = h("span");
    this.notices = h("div", { class: "notices", role: "status" });
    this.element = h("form", { class: "composer", onsubmit: (e) => e.preventDefault() }, this.notices, this.spot, this.box, h("div", { class: "row" }, this.model, this.meter, this.go));
    this.view = null;
    this.without = false;
  }

  grow() {
    this.box.style.height = "auto";
    this.box.style.height = `${Math.min(200, this.box.scrollHeight + 2)}px`;
  }

  send() {
    const text = this.box.value.trim();
    if (!text || this.busy) return;
    this.on.send(text, this.place);
  }

  clear() {
    this.box.value = "";
    this.grow();
  }

  focus() {
    this.box.focus();
  }

  /** What goes with a question now: where the user is, unless they said not to send it. */
  get place() {
    return this.without ? null : this.view;
  }

  /** `view`: where the user is (sk.context().scan). Whether it is sent stays as the user set it. */
  where(view = this.view) {
    this.view = view;
    if (!view?.scan_id) return fill(this.spot, h("span", { class: "muted small" }, t("没有打开的扫描")));
    const place = view.selected || view.folder || t("整个扫描");
    const all = [place, view.filter && t("过滤：{filter}", { filter: view.filter })].filter(Boolean).map(visible);
    const turn = (off) => () => {
      this.without = off;
      this.where();
      this.on.placed();
      this.spot.querySelector("button").focus();
    };
    fill(
      this.spot,
      h("span", { class: `chip ${this.without ? "off" : ""}`, title: all.join("\n") }, h("span", { class: "muted" }, view.selected ? t("选中") : t("在看")), h("bdi", { class: "end-of" }, all[0]), all[1] && h("bdi", { class: "filter" }, all[1])),
      this.without ? iconButton("plus", t("提问时带上位置"), turn(false)) : iconButton("close", t("提问时不带位置"), turn(true)),
    );
  }

  /** `s`: `{ busy, model, used: { tokens, limit, exact }, notices: [{ text, actions: [[label, run]] }] }` */
  state(s) {
    this.busy = s.busy;
    fill(this.model, h("span", { class: "name" }, s.model || t("选模型")));
    fill(this.go, s.busy ? h("button", { type: "button", class: "send stop", title: t("停下（Esc）"), "aria-label": t("停下"), onclick: () => this.on.stop() }, icon("stop")) : h("button", { type: "button", class: "send", title: t("发送（Enter）"), "aria-label": t("发送"), onclick: () => this.send() }, icon("send")));
    const { used } = s;
    const part = used ? Math.min(1, used.tokens / used.limit) : 0;
    fill(
      this.meter,
      used && [
        h("span", { class: `bar ${part >= NEARLY ? "full" : ""}` }, h("span", { style: `width:${Math.round(part * 100)}%` })),
        h("span", { class: "muted small", title: used.exact ? t("模型这次看了和写了多少，一共能装多少（词元）") : t("估计的用量，一共能装多少（词元）") }, `${used.exact ? "" : "≈"}${short(used.tokens)} / ${short(used.limit)}`),
      ],
    );
    const all = [...s.notices];
    if (!s.busy && part >= NEARLY) all.push({ text: t("这个对话快装满了（{n}%）。压缩后，发给模型的是一份摘要，原来的内容你还看得到。", { n: Math.round(part * 100) }), actions: [[t("压缩"), () => this.on.summarise()]] });
    // (only when it changes: it is read out)
    const key = JSON.stringify(all);
    if (key === this.told) return;
    this.told = key;
    fill(this.notices, all.map((n) => h("div", { class: "notice" }, h("span", null, n.text), (n.actions ?? []).map(([label, run]) => h("button", { type: "button", class: "ghost", onclick: run }, label)))));
  }
}
