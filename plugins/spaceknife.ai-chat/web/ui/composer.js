// Where the user writes: the question, what goes with it (the place they are at), the model, how
// full the context is, send and stop.

import { short, t } from "../core/i18n.js";
import { NEARLY } from "../core/context.js";
import { fill, h, icon, iconButton } from "./dom.js";

export class Composer {
  /** @param on `send(text, view)`, `stop()`, `model()`, `summarise()`, `reveal(path, scan)` */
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
    this.place = h("div", { class: "place-row" });
    this.model = h("button", { type: "button", class: "model", title: t("选模型"), onclick: () => on.model() });
    this.meter = h("div", { class: "meter" });
    this.go = h("span");
    this.notice = h("div", { class: "notice", role: "status", hidden: true });
    this.element = h("form", { class: "composer", onsubmit: (e) => e.preventDefault() }, this.notice, this.place, this.box, h("div", { class: "row" }, this.model, this.meter, this.go));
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
    this.on.send(text, this.without ? null : this.view);
  }

  clear() {
    this.box.value = "";
    this.grow();
  }

  focus() {
    this.box.focus();
  }

  /** `view`: where the user is (sk.context().scan). */
  where(view) {
    const place = view?.selected || view?.folder || "";
    if (place !== (this.view?.selected || this.view?.folder || "")) this.without = false;
    this.view = view;
    if (!place) return fill(this.place, h("span", { class: "muted small" }, t("没有打开的扫描")));
    fill(
      this.place,
      h("span", { class: `chip ${this.without ? "off" : ""}`, title: place }, h("span", { class: "muted" }, view.selected ? t("选中") : t("在看")), h("bdi", { class: "end-of" }, place)),
      this.without
        ? iconButton("plus", t("问题里带上这个位置"), () => ((this.without = false), this.where(view)))
        : iconButton("close", t("这个问题不带位置"), () => ((this.without = true), this.where(view))),
    );
  }

  /** `s`: `{ busy, model, used: { tokens, limit, exact }, ready }` */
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
    const nearly = !s.busy && part >= NEARLY;
    this.notice.hidden = !nearly && !s.note;
    fill(
      this.notice,
      s.note ? h("span", null, s.note) : null,
      nearly && !s.note ? [h("span", null, t("这个对话快装满了（{n}%）。压缩后，发给模型的是一份摘要，原来的内容你还看得到。", { n: Math.round(part * 100) })), h("button", { type: "button", class: "ghost", onclick: () => this.on.summarise() }, t("压缩"))] : null,
    );
  }
}
