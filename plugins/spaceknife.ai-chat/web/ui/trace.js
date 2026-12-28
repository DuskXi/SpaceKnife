// What one points at in the chat, with the mouse or the keyboard, lights up on the map: a row, a cell or a
// mark of a chart, a path in the text, a tag of what is attached. Only a help: where the program can't do
// it, nothing happens.

import { t } from "../core/i18n.js";
import { h } from "./dom.js";

/** Pointing for less than this many milliseconds is passing by. */
const WAIT = 80;
/** The program puts the light out by itself when it hears nothing for ten seconds. */
const AGAIN = 8000;

const known = new WeakMap();

/** Says what an element stands for: `what()` gives `{ scan_id, paths?, class_id?, filter? }`, or null. */
export const traced = (element, what) => (known.set(element, what), element);

const mixed = (x) => !!x?.paths && !!(x.class_id || x.filter);

/** Watches all of `root`. */
export function follow(root) {
  const words = h("span", { class: "tip away", role: "presentation", hidden: true });
  let at = null; // the element that is pointed at
  let timer = null;
  let lit = false;
  let turn = 0;
  let both = true; // whether the program takes places together with a class or a filter
  let watch = null; // while something is lit: looks whether what stands for it is still there
  const send = async (x) => {
    try {
      return await sk.view.hover(x);
    } catch (e) {
      if (mixed(x) && e?.code === "BAD_REQUEST") both = false;
      return null;
    }
  };
  const to = (x, mouse = null) => {
    if (x === at) return;
    at = x;
    turn++;
    clearTimeout(timer);
    words.hidden = true;
    const what = x && typeof sk.view?.hover === "function" ? known.get(x)() : null;
    // (only one of the two would be more than was meant: then rather nothing)
    if (!what || (mixed(what) && !both)) {
      if (lit) void send(null);
      lit = false;
      clearInterval(watch);
      return;
    }
    const mine = turn;
    timer = setTimeout(async () => {
      lit = true;
      clearInterval(watch);
      let told = Date.now();
      watch = setInterval(() => {
        if (!at?.isConnected) return to(null);
        if (Date.now() - told < AGAIN) return;
        told = Date.now();
        void send(what);
      }, 400);
      const said = await send(what);
      if (mine !== turn || said?.shown !== 0 || !(said.outside > 0) || !x.isConnected) return;
      // it is there, but not where the map is now
      words.textContent = x.closest(".go, .path, .box-of, .spot") ? t("现在的画面里没有它，点一下过去") : t("现在的画面里没有它");
      if (words.parentNode !== root) root.append(words);
      words.hidden = false;
      const box = x.getBoundingClientRect();
      const [left, top] = mouse ? [mouse.clientX + 10, mouse.clientY + 18] : [box.left, box.bottom + 4];
      words.style.left = `${Math.max(4, Math.min(left, window.innerWidth - words.offsetWidth - 4))}px`;
      words.style.top = `${Math.max(4, Math.min(top, window.innerHeight - words.offsetHeight - 4))}px`;
    }, WAIT);
  };
  const of = (e) => {
    for (let x = e.target; x && x !== root; x = x.parentElement) if (known.has(x)) return x;
    return null;
  };
  root.addEventListener("pointerover", (e) => to(of(e), e));
  root.addEventListener("pointerleave", () => to(null));
  root.addEventListener("focusin", (e) => to(of(e)));
  root.addEventListener("focusout", () => to(null));
  window.addEventListener("blur", () => to(null));
  document.addEventListener("visibilitychange", () => document.hidden && to(null));
}
