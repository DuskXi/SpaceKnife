// The conversations that are kept: open, rename, delete, save as a file.

import { chats } from "../core/chats.js";
import { count, t } from "../core/i18n.js";
import { fill, h, iconButton } from "./dom.js";

const day = (ms) => {
  const d = new Date(ms);
  return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString(undefined, { timeStyle: "short" }) : d.toLocaleDateString();
};

export class History {
  /** @param on `going(id)`: whether it is being answered, `asking(id)`: and waits for the user, `stop(id)`, `open(id)`, `remove(id)`, `rename(id, title)`, `save(id, kind)`, `current()` */
  constructor(on) {
    this.on = on;
    this.element = h("div", { class: "page" });
  }

  show() {
    const { list } = chats;
    fill(this.element, h("h2", null, t("对话")), list.length ? h("ul", { class: "chats" }, list.map((e) => this.row(e))) : h("p", { class: "muted" }, t("还没有对话")));
  }

  row(e) {
    const li = h("li", { class: e.id === this.on.current() ? "on" : null });
    const plain = () =>
      fill(
        li,
        h("button", { type: "button", class: "open", onclick: () => this.on.open(e.id) }, h("span", { class: "name" }, e.title || t("对话")), h("span", { class: "muted small" }, this.on.asking(e.id) ? t("在等你决定") : this.on.going(e.id) ? t("还在问模型…") : day(e.updated))),
        this.on.going(e.id) && iconButton("stop", t("停下"), () => this.on.stop(e.id)),
        iconButton("edit", t("改名"), rename),
        iconButton("save", t("存成文件"), save),
        iconButton("bin", t("删除"), remove),
      );
    const back = () => {
      plain();
      li.querySelector("button").focus();
    };
    const keys = (yes) => (ev) => {
      if (ev.isComposing) return;
      if (ev.key === "Enter" && yes) (ev.preventDefault(), yes());
      if (ev.key === "Escape") (ev.preventDefault(), back());
    };
    const rename = () => {
      const box = h("input", { class: "field", type: "text", value: e.title, maxlength: "80", "aria-label": t("改名") });
      const ok = () => {
        const title = box.value.trim();
        if (title) this.on.rename(e.id, title);
        back();
      };
      box.addEventListener("keydown", keys(ok));
      fill(li, box, iconButton("check", t("好"), ok), iconButton("close", t("取消"), back));
      box.select();
      box.focus();
    };
    const save = () => {
      const as = (kind) => () => (this.on.save(e.id, kind), back());
      fill(li, h("span", { class: "sure", onkeydown: keys() }, h("button", { type: "button", class: "ghost", onclick: as("txt") }, t("文字")), h("button", { type: "button", class: "ghost", onclick: as("full") }, t("文字和查到的结果")), h("button", { type: "button", class: "ghost", onclick: as("json") }, t("全部（JSON，含思考和查到的结果）")), iconButton("close", t("取消"), back)));
      li.querySelector("button").focus();
    };
    const remove = () => {
      fill(li, h("span", { class: "sure", onkeydown: keys() }, h("span", { class: "sure-text" }, t("删除「{title}」？", { title: e.title || t("对话") })), h("button", { type: "button", class: "ghost danger", onclick: () => this.on.remove(e.id) }, t("删除")), h("button", { type: "button", class: "ghost", onclick: back }, t("取消"))));
      li.querySelectorAll("button")[1].focus();
    };
    plain();
    return li;
  }
}

export const howMany = () => t("{n} 个对话", { n: count(chats.list.length) });
