// The page: finds what can be made again in the open scan, lists it, and puts what the user ticked
// into the Delete basket when they press the button. It ticks nothing by itself and deletes nothing.

import { basketOf, MOST_IN_BASKET } from "./basket.js";
import { aboutProjects } from "./core/about.js";
import { byKind, choose, isIdle, NO_FILTER, steady } from "./core/choose.js";
import { cachesAsCsv, listAsCsv } from "./core/csv.js";
import { setLanguage, size, t } from "./core/i18n.js";
import { NO_DATES } from "./core/dates.js";
import { look, SMALLEST } from "./core/look.js";
import { nameOf, parentOf } from "./core/paths.js";
import { each } from "./core/reader.js";
import { placeText } from "./core/words.js";
import { chartsView, colourOf, daysText, rangeText } from "./ui/charts.js";
import { detailOf, shortName } from "./ui/detail.js";
import { arrange, fill, h, icon, iconButton, keepFocus, pick, refill, visible } from "./ui/dom.js";
import { cacheRow, marksOf, projectRow, unsureRow } from "./ui/rows.js";
import { skeleton, stepsView } from "./ui/steps.js";

const HALF_A_YEAR = 180;
const ROWS = 100;

let context = null; // sk.context()
let scan = null; // the scan that was looked through, and
let under = null; // the folder of it, or null
let drive = null; // the drive it is of: { path, total, free }; null: not known, or there are several
let result = null; // look(), while it goes on too
let about = null; // aboutProjects() of it
let dated = false; // whether no more dates will come
let working = null; // an AbortController while it looks
let life = null; // another, for what is asked about the result later
let saving = null; // another, while dates are looked for that a list to be saved needs
let tab = "projects";
let filter = { ...NO_FILTER };
let current = null; // the project whose details stand beside the list, and
let picked = false; // whether the user chose it: else it is the first
let shown = ROWS;
let notes = () => []; // what to know about the result, below it
const selected = new Set();

/** One message in words, with buttons: what came of something, or what went wrong. What there is to say about
 *  saving the list has a place of its own: it may come long after, beside another. */
const note = (place) => (text, ...more) => fill(ui[place], text && h("div", { class: "note", role: "alert" }, h("p", null, text), more, iconButton("close", t("知道了"), () => fill(ui[place]), { class: "icon-btn small" })));
const [say, sayOfSaving] = [note("said"), note("saving")];
const basket = basketOf({ say, changed: () => drawBasket() });

// The page has room for tables from the first of these widths on, for charts and details beside the list
// from the second; style.css has the same.
const wide = matchMedia("(min-width: 760px)");
const roomy = matchMedia("(min-width: 1280px)");

/** What the parts of the page (ui/) can see and do. */
const page = {
  selected,
  wide: () => wide.matches,
  roomy: () => roomy.matches,
  open: new Set(),
  /** Which explanations the user folded (false) or unfolded, by project and kind. */
  unfolded: new Map(),
  inBasket: basket.has,
  snapshot: () => scan?.source === "snapshot",
  working: () => !!working,
  scan: () => scan,
  drive: () => drive,
  projects: () => result?.projects ?? [],
  items: () => (result ? [...result.projects.flatMap((p) => p.items), ...result.unsure].filter((i) => selected.has(i.path)) : []),
  current: () => current,
  about: (p) => about(p),
  get filter() {
    return filter;
  },
  /** A row that has come into being: when a project's sources changed is asked for once it can be seen. */
  watch: (row) => inView.observe(row),
  /** Changes what is listed. */
  set(changes) {
    filter = { ...filter, ...changes };
    shown = ROWS;
    if (!chosen().some((c) => c.project === current)) picked = false; // (then the first that is listed)
    drawSide();
    drawList();
    drawDetail(false);
    for (const r of rows) r.show();
    charts.draw();
  },
  select(paths, on) {
    for (const p of paths) on ? selected.add(p) : selected.delete(p);
    drawSelection();
  },
  /** Shows the details of a project: beside the list, or unfolded in it. */
  show(p) {
    if (!page.roomy()) {
      page.open.add(p.path);
      if (!chosen().some((c) => c.project === p)) page.set({ ...NO_FILTER, sort: filter.sort });
      shown = Math.max(shown, chosen().findIndex((c) => c.project === p) + 1);
      made.delete(p);
      drawList(false);
      rows.find((r) => r.project === p)?.scrollIntoView({ block: "nearest" });
      return;
    }
    [current, picked] = [p, true];
    drawSwitch("detail");
    drawDetail();
    for (const r of rows) r.show();
    charts.selection();
  },
  // (more than one a second is refused: nothing is lost)
  reveal: (path) => sk.view.reveal({ scan_id: scan.scan_id, path }).catch((e) => e.code !== "BUSY" && say(e.message)),
};

const inSight = new Set(); // projects whose rows can be seen
const inView = new IntersectionObserver((rows) => {
  for (const { target, isIntersecting } of rows) {
    if (isIntersecting) inSight.add(target.project), findSource(target.project);
    else inSight.delete(target.project);
  }
});
function findSource(p) {
  if (!result || p.last === undefined || p.changed !== undefined) return;
  result.source(p).then(() => redate(p));
}
/** Writes a project's dates anew where they stand. */
function redate(p) {
  made.get(p)?.redate();
  if (p === current) ui.detail.querySelector("dl.about")?.redate();
}

// ------------------------------------------------------------------ the frame

const ui = Object.fromEntries(["top", "news", "said", "saving", "tabs", "side", "list", "detail", "switch", "foot"].map((name) => [name, h("div", { class: name })]));
const steps = stepsView(() => working?.abort());
const charts = chartsView(page);
fill(ui.news, ui.said, ui.saving);
ui.list.id = "list";
ui.list.setAttribute("role", "tabpanel");
ui.tabs.setAttribute("role", "tablist");
ui.fold = h("details", { class: "fold" });
ui.main = h("main", null, ui.fold, ui.list);
ui.beside = h("aside", { class: "beside", "data-shows": "charts" }, ui.switch, ui.detail);
document.body.append(ui.top, steps.box, ui.news, ui.tabs, h("div", { class: "work" }, ui.side, ui.main, ui.beside), ui.foot);

/** The charts stand beside the list, or folded above it. */
function placeCharts() {
  fill(ui.fold, h("summary", null, icon("chart"), t("图表")));
  (page.roomy() ? ui.beside : ui.fold).append(charts.box);
  drawSwitch();
}
/** Which of the two stands there, where there isn't room for both. */
function drawSwitch(what = ui.beside.dataset.shows) {
  ui.beside.dataset.shows = what;
  refill(ui.switch, [["charts", "图表"], ["detail", "项目详情"]].map(([id, name]) => h("button", { type: "button", "data-key": id, "aria-pressed": String(id === what), onclick: () => drawSwitch(id) }, t(name))));
}

function drawTop() {
  // (a folder of another scan is none of this one: the user may be looking at that now)
  const here = !scan || context?.scan?.scan_id === scan.scan_id ? context?.scan?.folder : null;
  const id = scan?.scan_id ?? context?.scan?.scan_id;
  // (which one: where the page has a tab of its own the picture of it isn't in sight)
  const options = [[null, scan ? t("整个扫描：{name}", { name: scanName(scan) }) : t("整个扫描")]];
  if (here) options.push([here, t("当前文件夹：{name}", { name: visible(nameOf(here)) })]);
  if (under && under !== here) options.push([under, visible(nameOf(under))]);
  ui.top.hidden = !context?.scan && !scan;
  fill(ui.top,
    pick(t("看哪里"), options, under, (where) => start(where, id), "always-list"),
    iconButton("refresh", t("重新查"), () => start(under, id), { disabled: !!working }, t("重新查")),
    iconButton("save", t("把现在的列表存成 CSV"), save, { disabled: !result || !!saving }, t("存成 CSV")));
}

function drawTabs() {
  const tabs = [["projects", "项目", result?.projects.length], ["unsure", "拿不准", result?.unsure.length], ["caches", "共用缓存", result?.caches.length]];
  const go = (to) => {
    tab = to;
    shown = ROWS;
    drawTabs();
    drawList();
    ui.main.scrollTop = 0;
    ui.tabs.querySelector("[aria-selected=true]").focus();
  };
  const keys = (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (step) go(tabs[(tabs.findIndex((x) => x[0] === tab) + step + tabs.length) % tabs.length][0]);
  };
  refill(ui.tabs, tabs.map(([id, name, n]) => h("button", { type: "button", role: "tab", "data-key": `tab/${id}`, "aria-controls": "list", "aria-selected": String(id === tab), tabindex: id === tab ? "0" : "-1", onclick: () => go(id), onkeydown: keys }, t(name), h("span", { class: "count" }, String(n ?? 0)))));
  ui.tabs.hidden = !result;
}

/** What is chosen from the lists: with a range drawn on a chart as one more. */
const withRange = (options, from, to, text) => (to === Infinity && options.some((o) => o[0] === from) ? [options, from] : [[...options, [-1, rangeText(from, to, text)]], -1]);

function drawSide() {
  const kinds = byKind(page.projects().flatMap((p) => p.items));
  const orMore = (n) => t("{size} 以上", { size: size(n) });
  const [ages, age] = withRange([[0, t("不限时间")], [30, t("30 天以上没动")], [90, t("90 天以上没动")], [180, t("180 天以上没动")]], filter.idle, filter.until, daysText);
  const [sizes, least] = withRange([[0, t("不限大小")], ...[100 << 20, 2 ** 30, 10 * 2 ** 30].map((n) => [n, orMore(n)])], filter.size, filter.most, size);
  ui.side.style.setProperty("--most", String(kinds[0]?.[1] ?? 1));
  refill(ui.side,
    !page.snapshot() && pick(t("没动多久"), ages, age, (v) => v >= 0 && page.set({ idle: v, until: Infinity })),
    pick(t("大小"), sizes, least, (v) => v >= 0 && page.set({ size: v, most: Infinity })),
    pick(t("排序"), ORDERS.map(([id, text]) => [id, t(text)]), filter.sort, (sort) => page.set({ sort }), "list-only"),
    pick(t("类别"), [["", t("全部类别")], ...kinds.map(([k, bytes]) => [k.id, shortName(k), bytes, size(bytes), colourOf(k)])], filter.kind, (kind) => page.set({ kind })));
}

// ------------------------------------------------------------------ the lists

const ORDERS = [["size", "最大的在前"], ["idle", "最久没动的在前"], ["name", "按名字排"]];
let part = []; // what is listed now, and
let rows = []; // the rows of the projects in it
const made = new Map(); // rows by what they stand for, to be shown again as they are
const again = (x, make) => made.get(x) ?? made.set(x, make()).get(x);
const bones = skeleton(8);
const chosen = () => (result ? choose(result.projects, filter) : []);

/** What the filter leaves out, each with a button that takes it off. */
function chips() {
  const one = (text, off) => h("button", { type: "button", class: "chip", "data-key": `off/${text}`, title: t("去掉这个筛选"), onclick: () => page.set(off) }, text, icon("close", 12));
  const kind = filter.kind && page.projects().flatMap((p) => p.items).find((i) => i.kind.id === filter.kind)?.kind;
  return [
    (filter.idle > 0 || filter.until !== Infinity) && one(t("{range}没动", { range: rangeText(filter.idle, filter.until, daysText) }), { idle: 0, until: Infinity }),
    (filter.size > 0 || filter.most !== Infinity) && one(rangeText(filter.size, filter.most, size), { size: 0, most: Infinity }),
    kind && one(shortName(kind), { kind: "" }),
  ].filter(Boolean);
}

const TABS = {
  projects: {
    none: () => (working ? null : "没有找到，或者都被筛掉了。"),
    row: (c) => again(c.project, () => projectRow(c, page)),
    intro(all) {
      const old = all.filter((c) => isIdle(c.project, HALF_A_YEAR)).flatMap((c) => c.items.map((i) => i.path)).filter((p) => !basket.has(p));
      const off = chips();
      return h("div", { class: "intro" },
        h("p", { class: "sum" }, h("strong", null, size(all.reduce((n, c) => n + c.size, 0))), ` ${t("由工具生成，一般能重新生成：{n} 个项目里的 {folders} 个文件夹", { n: all.length, folders: all.reduce((n, c) => n + c.items.length, 0) })}`),
        off.length > 0 && h("div", { class: "off" }, off),
        !page.snapshot() && h("button", { type: "button", class: "ghost", "data-key": "old", title: t("源码、工具生成的东西和所在的仓库，都半年以上没有写过"), disabled: !dated || !old.length, onclick: () => page.select(old, true) }, t(dated ? "选中半年没动的（{n} 项）" : "选中半年没动的（正在看日期）", { n: old.length })));
    },
    head: () => {
      const by = (sort, text, className) => h("button", { type: "button", class: className, "data-key": `by/${sort}`, "aria-pressed": String(filter.sort === sort), onclick: () => page.set({ sort }) }, t(text), filter.sort === sort && icon("down"));
      return h("div", { class: "cols" }, h("span"), by("name", "项目"), h("span", null, t("里面有什么")), by("idle", "源码上次改动"), by("size", "大小", "right"));
    },
  },
  unsure: { none: () => "没有拿不准的。", row: (i) => again(i, () => unsureRow(i, page)), intro: () => h("p", { class: "intro quiet" }, t("名字像工具生成的，但没有找到证据，或者里面可能有别的东西。点路径在视图里看看，再决定。")) },
  caches: { none: () => "这次扫描里没有找到共用的缓存。", row: (c) => again(c, () => cacheRow(c, page)), intro: () => h("p", { class: "intro quiet" }, t("这些是几个项目共用的。要清理，用它们自己的命令：复制到终端里运行。这里不会替你运行，也不建议直接删文件夹。命令清的是你这个用户自己的缓存。")) },
};

const parts = { intro: h("div"), head: h("div", { class: "head-of" }), rows: h("ul", { class: "rows" }), after: h("div", { class: "below" }) };

/** @param anew whether the rows are made again; else those that are there stay, and their order while more
 *  is being found */
function drawList(anew = true) {
  document.body.dataset.tab = tab;
  ui.side.hidden = ui.fold.hidden = !result || tab !== "projects";
  if (anew) made.clear();
  if (!result) {
    [part, rows] = [[], []];
    fill(ui.list, working && h("ul", { class: "rows" }, bones));
    return drawSelection();
  }
  const { none, row, intro, head } = TABS[tab];
  let all = tab === "projects" ? chosen() : [...result[tab]].sort((a, b) => b.size - a.size);
  if (tab === "projects" && working && !anew) all = steady(all, rows.map((r) => r.project));
  part = all.slice(0, shown);
  parts.rows.style.setProperty("--most", String(all.reduce((n, x) => Math.max(n, x.size), 1)));
  const list = part.map(row);
  rows = tab === "projects" ? list : [];
  const more = all.length - part.length;
  refill(parts.head, all.length > 0 && head?.());
  refill(parts.intro, all.length ? intro(all) : [none() && h("p", { class: "intro quiet" }, t(none())), tab === "projects" && h("div", { class: "off" }, chips())]);
  arrange(parts.rows, [...list, tab === "projects" && working && !dated && bones.slice(0, list.length ? 2 : 8)]);
  fill(parts.after,
    more > 0 && h("button", { type: "button", class: "ghost more", onclick: () => ((shown += ROWS), drawList()) }, t("再显示一些（还有 {n} 个）", { n: more })),
    notes().map((n) => h("p", { class: "after quiet" }, n)));
  if (parts.rows.parentElement !== ui.list) fill(ui.list, Object.values(parts));
  drawSelection();
}

/** What is in the Delete basket has changed: only the rows it changes are made again, a click may be on its way
 *  to another. */
function drawBasket() {
  for (const [of, row] of made) if (row.marks !== undefined && row.marks !== marksOf(row.items, page)) made.delete(of);
  drawList(false);
  drawDetail(false);
}

let drawn = ""; // what the details show, as they were drawn last
/** The details beside the list: of the project that was clicked, or of the first. */
function drawDetail(anew = true) {
  ui.beside.hidden = !working && !page.projects().length;
  if (!page.roomy()) return;
  if (!picked || !page.projects().includes(current)) [current, picked] = [(tab === "projects" && part[0]?.project) || page.projects().find((p) => p === current) || null, false];
  const now = [current?.path, current && marksOf(current.items, page)].join("\n");
  if (!anew && now === drawn) return;
  drawn = now;
  if (current) findSource(current);
  const c = current && { project: current, items: current.items };
  refill(ui.detail, c ? detailOf(c.project, c.items, page) : working ? h("div", { class: "skeleton wait", "aria-hidden": "true" }, h("span"), h("span"), h("span")) : h("p", { class: "quiet" }, t("点左边的一个项目，这里写它的详情。")));
}

/** What is ticked, everywhere it shows, without making the lists anew: the keyboard stays where it is. */
function drawSelection() {
  for (const box of document.querySelectorAll(".work [data-path]")) box.checked = selected.has(box.dataset.path);
  for (const { all, paths } of rows) {
    const n = paths.filter((p) => selected.has(p)).length;
    all.checked = n > 0 && n === paths.length;
    all.indeterminate = n > 0 && n < paths.length;
  }
  const items = page.items();
  // what can be seen now: folders of a project that isn't unfolded show in its box
  const seen = new Set([...rows.flatMap((r) => r.items), ...(tab === "unsure" ? part : [])].map((i) => i.path));
  const hidden = items.filter((i) => !seen.has(i.path)).length;
  const elsewhere = items.filter((i) => placeText(i.place)).length;
  const mine = basket.items.filter((b) => b.mine).length;
  const room = Math.max(0, MOST_IN_BASKET - mine);
  const many = items.length > room;
  const now = many ? [...items].sort((a, b) => b.size - a.size).slice(0, room) : items;
  ui.foot.hidden = !result || tab === "caches";
  refill(ui.foot,
    h("div", { class: "chosen" },
      h("p", { role: "status" }, items.length ? h("strong", null, t("选了 {n} 项，{size}", { n: items.length, size: size(items.reduce((n, i) => n + i.size, 0)) })) : t("还没有选"), items.length > 0 && h("button", { type: "button", class: "link", onclick: () => page.select([...selected], false) }, t("全部不选"))),
      hidden > 0 && h("p", { class: "quiet" }, t("其中 {n} 项现在看不见：在另一栏、被筛掉了，或者还没有显示出来", { n: hidden })),
      elsewhere > 0 && h("p", { class: "warn" }, t("其中 {n} 项由云盘同步，或者在网络盘上：删了，别处也会删", { n: elsewhere })),
      page.snapshot() ? h("p", { class: "warn" }, t("这是一个快照，不能从这里放进删除篮：重新扫描这个地方，再来勾。")) : many ? h("p", { class: "warn" }, t("一个插件最多往删除篮里放 {n} 项，已经放了 {mine} 项。", { n: MOST_IN_BASKET, mine })) : h("p", { class: "quiet" }, t("放进去还不会删。去删除篮里看一遍，由你决定删不删。")),
      mine > 0 && h("p", { class: "quiet" }, t("删除篮里有 {n} 项是从这里放进去的", { n: mine }), h("button", { type: "button", class: "link", onclick: basket.takeOut }, t("全部取出")))),
    h("button", { type: "button", class: "primary", "data-key": "stage", disabled: !now.length || basket.asking || page.snapshot(), onclick: () => stage(now) }, icon("basket"), basket.asking ? t("等你回答…") : many && room ? t("先放最大的 {n} 项", { n: room }) : t("放进删除篮")));
  charts.selection();
}

// What comes in is drawn a few times a second, and not under a pointer that is on its way to something.
let soon = null;
let pointed = 0;
let here = false; // whether the pointer is on the page
ui.main.addEventListener("pointermove", () => (pointed = performance.now()));
for (const type of ["pointermove", "pointerover"]) addEventListener(type, () => (here = true));
document.documentElement.addEventListener("pointerleave", () => {
  here = false;
  // nothing can jump away from under it now; but when the program moves the page, it may only seem to leave
  setTimeout(() => here || steps.fold(), 300);
});
let high = 0; // the steps above the list; what they grow by, it is scrolled, so that it stays under the pointer
new ResizeObserver(() => {
  const now = steps.box.getBoundingClientRect().height;
  if (here && rows.length && high && now > high) ui.main.scrollTop += now - high;
  high = now;
}).observe(steps.box);
function drawSoon() {
  soon ??= setTimeout(function draw() {
    if (performance.now() - pointed < 500) return void (soon = setTimeout(draw, 200));
    soon = null;
    drawTabs();
    if (!document.activeElement?.matches(".side select")) drawSide(); // (it may be unfolded now)
    drawList(false);
    charts.draw();
    drawDetail(false);
    for (const r of rows) r.show();
  }, 250);
}

// ------------------------------------------------------------------ what it does

/** Looks through a scan, or a folder of it (`where`). `which`: the scan's id; without one (and then without a
 *  folder) the scan the user is looking at, or else the one that was looked through before. */
async function start(where = null, which = null) {
  working?.abort();
  life?.abort();
  const mine = (working = new AbortController());
  const ended = (life = new AbortController()).signal;
  inSight.clear();
  const { signal } = mine;
  under = where;
  result = current = drive = null;
  picked = false;
  notes = () => [];
  dated = false;
  selected.clear();
  for (const tell of [say, sayOfSaving]) tell(null);
  let asked = 0;
  const tools = { call: (...a) => (asked++, sk.tools.call(...a)) };
  const numbers = () => {
    const all = page.projects();
    return { projects: all.length, folders: all.reduce((n, p) => n + p.items.length, 0), bytes: all.reduce((n, p) => n + p.size, 0), items: scan.items, asked };
  };
  let clock;
  let all = false; // whether it got to the end
  try {
    context = await sk.context();
    for (const draw of [drawTop, drawTabs, drawSide, drawList, charts.draw, drawDetail]) draw();
    scan = await finishedScan(signal, which ?? context.scan?.scan_id ?? scan?.scan_id);
    if (!scan) return;
    // The folder was one of a scan that is closed now. (Paths don't say it: the user's own folder may be
    // written as `~` in one and not in the other.)
    if (scan.scan_id !== which) under = null;
    drawTop();
    if (page.snapshot()) Object.assign(filter, { idle: 0, until: Infinity });
    void readDrive(scan, ended);
    await basket.read();
    signal.throwIfAborted();
    steps.begin();
    steps.tick(numbers());
    clock = setInterval(() => steps.tick(numbers()), 300);
    const found = (out, p) => {
      if (signal.aborted) return;
      if (!result) {
        [result, about] = [out, aboutProjects({ tools: sk.tools, scan, out, ended })];
        drawTop();
      }
      made.delete(p);
      drawSoon();
    };
    let failed = null;
    try {
      found(await look({ tools, scan, under, signal, ended, step: (s) => signal.aborted || steps.step(s), found }));
      await result.dates((p) => {
        redate(p);
        if (inSight.has(p)) findSource(p);
        drawSoon();
      });
    } catch (e) {
      if (working !== mine) return; // started again meanwhile
      if (!result && !signal.aborted) throw e;
      failed = e;
    }
    if (working !== mine) return;
    finish(failed, signal.aborted);
    all = !failed && !signal.aborted;
  } catch (e) {
    if (working !== mine) return;
    if (signal.aborted) say(t("停下来了。"));
    else sayFailed(e);
  } finally {
    clearInterval(clock);
    if (working === mine) {
      working = null;
      steps.end(all && here && numbers());
      drawTop();
      if (result) drawSoon();
      else if (scan) drawList();
      charts.draw();
    }
  }
}

/** How much room there is on the drive of a scan. The number is of when it was scanned; that of a whole drive
 *  goes on with it while the program watches it. That of a snapshot is of nobody knows when, and how much is
 *  free isn't always said: then nothing is. */
async function readDrive(of, signal) {
  if (of.source === "snapshot" || of.roots.length > 8) return; // (not a question for each of very many)
  const all = await Promise.all(of.roots.map((path) => sk.tools.call("describe", { scan_id: of.scan_id, path, top: 0 }, { signal }).then((r) => r.drive, () => null)));
  if (scan !== of || signal.aborted || !all[0]?.total || all[0].free == null || all.some((d) => d?.path !== all[0].path)) return;
  drive = all[0];
  charts.selection();
}

const sayFailed = (e) => say(t(e.code === "PERMISSION_DENIED" ? "没有看扫描的权限：在设置的「插件」页里打开它。" : "没有查完：{why}", { why: e.message }), h("button", { type: "button", class: "ghost", onclick: () => start(under, scan?.scan_id) }, t("再试一次")));

/** Nothing more will come: what there is to know about what did. `failed`: why not all of it did; `stopped`:
 *  because the user said so. */
function finish(failed, stopped) {
  // (without some of the dates the list is as good as it was, only those never count as old)
  const undated = page.projects().filter((p) => p.last === undefined);
  for (const p of undated) made.delete(Object.assign(p, NO_DATES));
  dated = true;
  if (stopped) say(t("停下来了。已经找到的都在，照样能看、能勾。"));
  else if (failed) sayFailed(failed);
  const found = result;
  notes = () =>
    [
      failed && t("没有查完：可能还有别的没有列出来，{n} 个项目没有查日期。", { n: undated.length }),
      found?.missed > 0 && t("有 {n} 处没有看成（可能刚被删掉）：和它们有关的不一定全。", { n: found.missed }),
      found?.unplaced && t("没有查成这些项目是不是由云盘同步、在不在网络盘上：没有标记的也可能是。"),
      scan.unreadable_folders > 0 && t("扫描时有 {n} 个文件夹读不到，里面有什么、什么时候改的都不知道。", { n: scan.unreadable_folders }),
      found?.cut && t("符合的太多，只看了最大的一部分。选一个小一点的文件夹再查，会更全。"),
      scan.state !== "done" && t("这次扫描没有扫完，没扫到的地方不在这里。"),
      page.snapshot() && t("这是一个快照：写的是那时候的情况，现在可能不一样了，所以不按多久没动来挑。"),
      t("小于 {size} 的没有列出。只看了名字、位置、大小和时间，没有读文件内容。", { size: size(SMALLEST) }),
    ].filter(Boolean);
}

const isGoing = (s) => ["queued", "scanning"].includes(s.state);
const scanName = (s) => s.roots.map(visible).join(t("、"));

/** The scan with an id, once it is finished. When there is none (the user is on a page without a scan): the
 *  only one that is open; of several the user chooses. null: none to look through now. */
async function finishedScan(signal, id) {
  for (;;) {
    const scans = (await sk.tools.call("list_scans", {}, { signal })).scans.filter((x) => x.state !== "failed");
    const s = scans.find((x) => x.scan_id === id) ?? (scans.length === 1 ? scans[0] : null);
    if (!s) {
      ui.beside.hidden = true;
      fill(ui.list, h("div", { class: "empty" }, icon("code", 28), ...(scans.length ? whichScan(scans) : [h("h2", null, t("还没有打开的扫描")), h("p", null, t("先在 SpaceKnife 里扫描你放代码的盘或文件夹，扫完这里会自己开始找。"))])));
      return null;
    }
    if (!isGoing(s)) return s;
    id = s.scan_id;
    steps.wait(t("扫描还没有完，完了就开始找。"), s.progress ?? null);
    await new Promise((done) => setTimeout(done, 1000));
    signal.throwIfAborted();
  }
}

const whichScan = (scans) => [
  h("h2", null, t("看哪一个扫描？")),
  h("ul", { class: "scans" }, scans.map((s) => h("li", null, h("button", { type: "button", class: "ghost", onclick: () => start(null, s.scan_id) }, h("span", { class: "text" }, scanName(s)), h("span", { class: "quiet" }, isGoing(s) ? t("正在扫描") : s.source === "snapshot" ? t("快照") : size(s.size_on_disk)))))),
];

async function stage(items) {
  // (what was not put in stays ticked, for another try)
  for (const path of await basket.stage(scan.scan_id, items.map((i) => i.path))) selected.delete(path);
  drawBasket();
}

/** Finds out when the sources of some projects changed, those whose rows nobody has seen. It says how far it is;
 *  the user can go on without the rest. → whether the list is still the same */
async function findSources(missing) {
  const of = result;
  const { signal } = (saving = new AbortController());
  drawTop(); // (the button to save rests meanwhile)
  const far = h("p", { class: "quiet", "aria-live": "off" }); // (a screen reader reads the rest once, not each number)
  const text = t("正在补查没有看过的项目的源码日期，查完就存。");
  const draw = (n) => {
    far.textContent = `${n} / ${missing.length}`;
    // (so that it goes on when it is put away; the search tells of itself, and some still come after the end)
    if (!working && !signal.aborted && result === of) steps.told?.set({ text, done: n, total: missing.length, show: "icon" });
  };
  let n = 0;
  draw(n);
  sayOfSaving(text, far, h("button", { type: "button", class: "ghost", onclick: () => saving?.abort() }, t("不等了，现在就存")));
  const enough = new Promise((r) => [signal, life.signal].forEach((s) => s.addEventListener("abort", r, { once: true })));
  await Promise.race([enough, each(missing, async (p) => {
    if (signal.aborted || result !== of) return;
    await of.source(p);
    redate(p);
    draw(++n);
  })]);
  if (!working && result === of) steps.told?.done(); // (else a search is still at it, or another)
  saving = null;
  drawTop();
  sayOfSaving(null);
  return result === of;
}

async function save() {
  // what is listed now, whatever the user turns to while dates are looked for
  const [which, projects, { unsure, caches }] = [tab, chosen(), result];
  const missing = which === "projects" ? projects.map((c) => c.project).filter((p) => p.last !== undefined && p.changed === undefined) : [];
  if (missing.length && !(await findSources(missing))) return; // another search began meanwhile
  const text = which === "caches" ? cachesAsCsv(caches) : listAsCsv(which === "projects" ? projects : [], which === "unsure" ? unsure : []);
  try {
    if (await sk.files.save({ name: `${t("开发者清理")}.csv`, text })) sayOfSaving(t("存好了。"));
  } catch (e) {
    sayOfSaving(e.code === "PERMISSION_DENIED" ? t("没有存文件的权限：在设置的「插件」页里打开它。") : t("没有存好：{why}", { why: e.message }));
  }
}

// ------------------------------------------------------------------ from the program, and the window

let commanded = false;
/** The commands of plugin.toml: they differ in where to look. */
async function command({ id }) {
  commanded = true;
  context = await sk.context();
  const { scan_id, folder, selected: chosen } = context.scan ?? {};
  // with nothing selected, the details the command stands in are those of the folder itself
  let where = { whole: null, folder, selected: chosen || folder }[id] || null;
  try {
    // (a file was selected: the folder it is in)
    if (id === "selected" && where && (await sk.tools.call("describe", { scan_id, path: where, top: 0 })).kind !== "dir") where = parentOf(where);
  } catch {
    return say(t("选中的已经不在扫描里了，可能刚被删掉。"), h("button", { type: "button", class: "ghost", onclick: () => start(null, scan_id) }, t("看整个扫描")));
  }
  await start(where, scan_id);
}

/** All of the page anew: the language changed, or the room it has. */
function drawAll() {
  steps.fold();
  keepFocus(document.body, () => {
    placeCharts();
    for (const draw of [drawTop, drawTabs, drawSide, drawList, charts.draw, drawDetail]) draw();
  });
}
for (const width of [wide, roomy]) width.addEventListener("change", () => result && drawAll());

// back from the basket: some may have been taken out, or deleted
addEventListener("focus", async () => {
  if (!result || working) return;
  void readDrive(scan, life.signal);
  const paths = () => basket.items.map((b) => b.path).join("\n");
  const before = paths();
  await basket.read();
  if (paths() !== before) drawBasket();
});

context = await sk.context();
setLanguage(context.language);
placeCharts();
sk.on("command", command);
sk.on("context", (c) => {
  const [language, open] = [context?.language, context?.scan?.scan_id];
  context = c;
  setLanguage(c.language);
  if (language && language !== c.language) {
    for (const tell of [say, sayOfSaving]) tell(null); // they were in the other one
    if (result) drawAll();
  }
  drawTop();
  if (c.scan?.scan_id === open || working) return;
  if (!result) start(null);
  else if (c.scan && c.scan.scan_id !== scan.scan_id) say(t("现在打开的是另一个扫描，这里列的还是之前那个。"), h("button", { type: "button", class: "ghost", onclick: () => start(null) }, t("查现在这个")));
});
await null; // (the command that opened the page, if one did, is heard by now)
if (!commanded) start(null);
