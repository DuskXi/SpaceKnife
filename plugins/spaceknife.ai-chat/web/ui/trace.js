// What one points at in the chat, with the mouse or the keyboard, lights up on the map: a row, a cell or a
// mark of a chart, a path in the text, a tag of what is attached. Only a help: where the program can't do
// it, nothing happens.

import { t } from "../core/i18n.js";
import { samePath, within } from "../core/paths.js";
import { several, toHover } from "../core/trace.js";
import { h } from "./dom.js";

/** Pointing for less than this many milliseconds is passing by. */
const WAIT = 80;
/** The program puts the light out by itself when it hears nothing for ten seconds. */
const AGAIN = 8000;

const known = new WeakMap();

/** Says what an element stands for: `what()` gives `{ scan_id, paths?, class_id?, filter? }`, or null. */
export const traced = (element, what) => (known.set(element, what), element);

let canvas = null;
/** What colour the chart has for it, `#rrggbb`, for the map to use the same; undefined when none of its own. */
function colourOf(x) {
  const e = x.querySelector(".swatch") ?? (x.parentElement?.matches(".strip") || x.namespaceURI?.endsWith("svg") ? x : null);
  if (!e) return undefined;
  const own = window.getComputedStyle(e);
  canvas ??= document.createElement("canvas").getContext?.("2d", { willReadFrequently: true });
  if (!canvas) return undefined;
  canvas.clearRect(0, 0, 1, 1);
  canvas.fillStyle = "#0000";
  canvas.fillStyle = e.namespaceURI?.endsWith("svg") ? own.fill : own.backgroundColor;
  canvas.fillRect(0, 0, 1, 1);
  const [red, green, blue, seen] = canvas.getImageData(0, 0, 1, 1).data;
  return seen === 255 ? `#${[red, green, blue].map((n) => n.toString(16).padStart(2, "0")).join("")}` : undefined;
}

/** Watches all of `root`. `shown()`: what the map shows now, `{ scan_id, folder }`. */
export function follow(root, shown = () => null) {
  const words = h("span", { class: "tip away", role: "presentation", hidden: true });
  let at = null; // the element that is pointed at
  let timer = null;
  let lit = false;
  let turn = 0;
  let watch = null; // while something is lit: looks whether what stands for it is still there
  let together = true; // whether the program takes places together with a class or a filter
  const send = async (x) => {
    try {
      return await sk.view.hover(x);
    } catch (e) {
      if (several(x) && e?.code === "BAD_REQUEST") {
        together = false;
        const { color, ...what } = x;
        const less = toHover(what, shown());
        return less && send({ ...less, ...(color && { color }) });
      }
      return null;
    }
  };
  /** Says something beside what is pointed at. */
  const tell = (x, mouse, text) => {
    words.textContent = text;
    if (words.parentNode !== root) root.append(words);
    words.hidden = false;
    const box = x.getBoundingClientRect();
    const [left, top] = mouse ? [mouse.clientX + 10, mouse.clientY + 18] : [box.left, box.bottom + 4];
    words.style.left = `${Math.max(4, Math.min(left, window.innerWidth - words.offsetWidth - 4))}px`;
    words.style.top = `${Math.max(4, Math.min(top, window.innerHeight - words.offsetHeight - 4))}px`;
  };
  const to = (x, mouse = null) => {
    if (x === at) return;
    at = x;
    turn++;
    clearTimeout(timer);
    words.hidden = true;
    const of = x && typeof sk.view?.hover === "function" ? known.get(x)() : null;
    const what = of && !of.nowhere && (together || !several(of)) ? { ...of } : toHover(of, shown());
    if (!what) {
      if (lit) void send(null);
      lit = false;
      clearInterval(watch);
      if (of?.nowhere) timer = setTimeout(() => tell(x, mouse, of.nowhere === "est" ? t("这是估的，图上没有") : t("这是算出来的，图上没有")), WAIT);
      return;
    }
    const mine = turn;
    timer = setTimeout(async () => {
      const color = colourOf(x);
      if (color) what.color = color;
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
      // (`not_now`: the user is doing something there; then nothing is said either)
      if (mine !== turn || said?.shown !== 0 || !(said.outside !== undefined || said.why === "not_here") || !x.isConnected) return;
      if (said.missing > 0 && !said.outside) return tell(x, mouse, t("这次扫描里没有它"));
      const goes = x.closest(".go, .path, .box-of, .spot");
      const folder = shown()?.folder;
      // in the folder the map shows, and yet not on it: no block of its own
      const tiny = !said.why && !!what.paths && !!folder && what.paths.some((p) => samePath(p, folder) || within(p, folder));
      if (said.why) words.textContent = goes ? t("旁边现在没有显示这次扫描，点一下过去") : t("旁边现在没有显示这次扫描");
      else if (tiny) words.textContent = goes ? t("太小，图上没有单独画出来，点一下过去") : t("太小，图上没有单独画出来");
      else words.textContent = goes ? t("现在的画面里没有它，点一下过去") : t("现在的画面里没有它");
      tell(x, mouse, words.textContent);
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
