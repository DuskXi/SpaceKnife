// A small menu over a button: what can be chosen, and a way on. Arrow keys, Home, End and Escape as in
// every menu.

import { fill, h, icon } from "./dom.js";

export class Menu {
  /** @param button what opens it @param what resolves with `[{ name, note, on, run } | null]` (null: a
   *  line between), or with nothing when it went elsewhere itself */
  constructor(button, what) {
    this.button = button;
    this.what = what;
    this.element = h("div", { class: "menu", role: "menu", hidden: true });
    button.setAttribute("aria-haspopup", "menu");
    button.setAttribute("aria-expanded", "false");
    button.addEventListener("click", () => (this.element.hidden ? this.open() : this.close()));
    this.element.addEventListener("keydown", (e) => this.key(e));
    // (a click elsewhere, or the focus going elsewhere)
    document.addEventListener("pointerdown", (e) => !this.element.hidden && !this.element.contains(e.target) && !button.contains(e.target) && this.close(false));
  }

  async open() {
    const items = await this.what();
    if (!items || !this.element.hidden) return;
    fill(
      this.element,
      items.map((x) =>
        x
          ? h(
              "button",
              { type: "button", tabindex: "-1", role: x.on === undefined ? "menuitem" : "menuitemradio", "aria-checked": x.on === undefined ? null : String(x.on), onclick: () => (this.close(), x.run()) },
              h("span", { class: "sign" }, x.on && icon("check", 14)),
              h("span", { class: "name" }, x.name),
              x.note && h("span", { class: "muted small" }, x.note),
            )
          : h("hr"),
      ),
    );
    this.element.hidden = false;
    this.button.setAttribute("aria-expanded", "true");
    (this.element.querySelector("[aria-checked=true]") ?? this.element.querySelector("button")).focus();
  }

  close(back = true) {
    if (this.element.hidden) return;
    this.element.hidden = true;
    this.button.setAttribute("aria-expanded", "false");
    if (back) this.button.focus();
  }

  key(e) {
    const all = [...this.element.querySelectorAll("button")];
    const at = all.indexOf(document.activeElement);
    const to = { ArrowDown: (at + 1) % all.length, ArrowUp: (at - 1 + all.length) % all.length, Home: 0, End: all.length - 1 }[e.key];
    if (to !== undefined) all[to].focus();
    else if (e.key === "Escape") this.close();
    else if (e.key === "Tab") return this.close(false);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }
}
