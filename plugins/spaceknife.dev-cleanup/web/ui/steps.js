// How far the search is: its four steps, each with how much of it is done, what was found up to now, and
// why it takes long when it does. A number stands there only when it is known.
//
// Where the program draws the progress of plugins itself (docs/plugins.md, section 5.7), it is told what goes
// on, and what it shows (the line, the bar, the button to stop) is left out here.

import { count, size, t } from "../core/i18n.js";
import { fill, h, icon, iconButton, visible } from "./dom.js";

const STEPS = [
  ["find", "找文件夹", "正在扫描结果里找…"],
  ["check", "核对旁证", "正在看旁边和里面有什么…"],
  ["sort", "认项目", "正在看各是哪个项目的…"],
  ["dates", "查日期", "正在看源码多久没动…"],
];
const SLOW = 4; // seconds, after which it says why
const EVERY = 250; // milliseconds between two reports to the program: each takes the place of a question (v1.js)

/** Tells the program what goes on: the last of what it is told, now and then. */
function reporter() {
  let next = null; // what is still to be told
  let clock = null;
  const send = () => {
    clock = next && setTimeout(send, EVERY);
    if (next) sk.busy.set(next);
    next = null;
  };
  return {
    set(what) {
      next = what;
      if (!clock) send();
    },
    done() {
      clearTimeout(clock);
      next = clock = null;
      sk.busy.done();
    },
  };
}

/** @param stop what the button in it does
 *  → `told`: the way to tell the program what goes on (`set`, `done`), or null */
export function stepsView(stop) {
  const line = h("p", { class: "status", role: "status" });
  const found = h("p", { class: "found" });
  const where = h("p", { class: "quiet at" });
  const why = h("p", { class: "quiet" });
  const list = h("ol");
  const theirs = sk.has("busy.set") ? reporter() : null;
  const box = h("section", { class: `steps ${theirs ? "told" : ""}`, hidden: true }, h("div", { class: "line" }, line, h("button", { type: "button", class: "ghost", onclick: stop }, t("停止"))), list, where, found, why);
  if (theirs) sk.on("stop", stop);
  const tell = (more) => theirs?.set({ text: line.textContent, stop: true, ...more });
  let far, from, inDates, now;

  const draw = () => {
    fill(list, STEPS.map(([id, name], i) => {
      const [done, total] = far[id];
      const over = i < now;
      const state = over ? "over" : total ? "now" : "ahead";
      return h("li", { class: state, "aria-current": i === now && "step" },
        h("span", { class: "mark", "aria-hidden": "true" }, over ? icon("check", 12) : String(i + 1)),
        h("span", { class: "text" }, t(name)),
        h("span", { class: "number" }, total ? `${count(done)} / ${count(total)}` : ""),
        h("span", { class: "track", "aria-hidden": "true" }, h("span", { style: `width:${total ? (100 * done) / total : 0}%` })));
    }));
  };
  /** What was found, and `more`. */
  const showFound = ({ projects, folders, bytes }, ...more) =>
    fill(found, h("span", null, h("strong", null, count(projects)), ` ${t("个项目", { n: projects })}`), h("span", null, h("strong", null, count(folders)), ` ${t("个文件夹", { n: folders })}`), h("strong", null, size(bytes)), more);
  const secondsSince = () => Math.round((performance.now() - from) / 1000);
  const fold = () => {
    box.hidden = true;
    box.style.height = "";
    box.classList.remove("kept");
  };

  return {
    line,
    box,
    told: theirs,
    fold: () => box.classList.contains("kept") && fold(),
    /** Before it can begin; `share`: how much of what it waits for is done, when that is known. */
    wait(text, share) {
      fold();
      box.hidden = false;
      line.textContent = text;
      fill(found, share != null && h("span", { class: "track" }, h("span", { style: `width:${100 * share}%` })));
      for (const e of [list, where, why]) fill(e);
      tell(share != null && { done: Math.round(100 * share), total: 100 });
    },
    begin() {
      far = Object.fromEntries(STEPS.map(([id]) => [id, [0, 0]]));
      [from, inDates, now] = [performance.now(), 0, 0];
      fold();
      box.hidden = false;
      fill(why);
      where.textContent = "\u00a0"; // (its line, as that of tick(), is there from the start: what is below doesn't move)
      line.textContent = t(STEPS[0][2]);
      draw();
      tell();
    },
    /** What look() tells of (`step`). */
    step({ what, done, total, at: folder }) {
      far[what] = [done, total];
      // (the steps in the middle go on side by side, and find more to do as they go)
      const at = what === "dates" ? 3 : far.find[0] < far.find[1] ? 0 : far.check[0] < far.check[1] ? 1 : 2;
      if (what === "dates") inDates ||= performance.now();
      if (at !== now) line.textContent = t(STEPS[at][2]);
      now = at;
      if (folder) where.textContent = visible(folder);
      draw();
      const [d, n] = far[STEPS[at][0]];
      tell({ done: d, total: n, detail: where.textContent.trim() || undefined });
    },
    /** What was found, and how long it has taken; `items`: of the scan, `asked`: calls. */
    tick(numbers) {
      const { items, asked } = numbers;
      const seconds = secondsSince();
      showFound(numbers, h("span", { class: "quiet" }, t("已经找了 {n} 秒", { n: seconds })));
      if (seconds < SLOW) return;
      const [done, total] = far.dates;
      const left = done >= 5 ? Math.ceil(((performance.now() - inDates) / 1000 / done) * (total - done)) : 0;
      why.textContent = now === 0 ? t("这次扫描有 {n} 项，搜一遍要几秒。", { n: items })
        : [t("程序限制插件每秒大约问 30 次，已经问了 {n} 次。找到的现在就能看、能勾。", { n: asked }), left > 1 && t("大约还要 {n} 秒。", { n: left })].filter(Boolean).join(" ");
    },
    /** It is over. With `numbers`, for tick(), the box stays, as high as it is, until fold(): the list below would
     *  jump up under a pointer that is about to tick something. */
    end(numbers) {
      theirs?.done();
      if (numbers) {
        box.style.height = `${box.getBoundingClientRect().height}px`;
        box.classList.add("kept");
        now = STEPS.length;
        draw();
        showFound(numbers, h("span", { class: "quiet" }, t("查完了，用了 {n} 秒", { n: secondsSince() })), iconButton("close", t("收起"), fold, { class: "icon-btn small" }));
      } else fold();
      line.textContent = "";
    },
  };
}

/** What stands in the list's place until something is found. */
export const skeleton = (n) => Array.from({ length: n }, () => h("li", { class: "skeleton", "aria-hidden": "true" }, h("span"), h("span"), h("span"), h("span")));
