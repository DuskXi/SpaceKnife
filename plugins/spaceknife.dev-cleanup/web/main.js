// The panel: finds what can be made again in the open scan, lists it, and puts what the user ticked
// into the Delete basket when they press the button. It ticks nothing by itself and deletes nothing.

import { byKind, choose, isIdle, NO_FILTER } from "./core/choose.js";
import { cachesAsCsv, listAsCsv } from "./core/csv.js";
import { setLanguage, size, t } from "./core/i18n.js";
import { look, SMALLEST } from "./core/look.js";
import { isInside, nameOf, parentOf } from "./core/paths.js";
import { placeText } from "./core/words.js";
import { fill, h, icon, iconButton, pick, visible } from "./ui/dom.js";
import { cacheRow, projectRow, shortName, unsureRow, whenCell } from "./ui/rows.js";

/** The program lets a plugin have this many items in the basket. */
const MOST_IN_BASKET = 200;
/** Why the program refuses, unasked, what the user said no to twice in the last minutes (crates/sk-server/
 *  src/plugins/stage.rs). TODO: a code instead of these words, once it gives one. */
const SAID_NO = /^the user was asked/;
const HALF_A_YEAR = 180;
const ROWS = 100;

let context = null; // sk.context()
let scan = null; // the scan that was looked through, and
let under = null; // the folder of it, or null
let result = null; // look()
let dated = false; // whether every project has its dates
let working = null; // an AbortController while it looks
let tab = "projects";
let filter = { ...NO_FILTER };
let shown = ROWS;
let basket = []; // { path, mine } of what is in it
let asking = false; // whether the program is asking the user before it puts something there
let notes = () => []; // what to know about the result, below it
const selected = new Set();

const page = {
  selected,
  /** Whether the lists are tables now (style.css has the same width). */
  wide: () => matchMedia("(min-width: 760px)").matches,
  open: new Set(),
  // (a group is some small files of a folder, not the folder)
  inBasket: (path) => basket.some((b) => b.kind !== "group" && (b.path === path || isInside(path, b.path))),
  snapshot: () => scan?.source === "snapshot",
  select(paths, on) {
    for (const p of paths) on ? selected.add(p) : selected.delete(p);
    drawSelection();
  },
  // (more than one a second is refused: nothing is lost)
  reveal: (path) => sk.view.reveal({ scan_id: scan.scan_id, path }).catch((e) => e.code !== "BUSY" && say(e.message)),
};

// ------------------------------------------------------------------ the frame

const ui = Object.fromEntries(["top", "progress", "news", "tabs", "side", "list", "foot"].map((name) => [name, h("div", { class: name })]));
ui.status = h("p", { class: "status", role: "status" });
ui.list.id = "list";
ui.list.setAttribute("role", "tabpanel");
ui.tabs.setAttribute("role", "tablist");
ui.main = h("main", null, ui.list);
document.body.append(ui.top, ui.progress, ui.status, ui.news, ui.tabs, h("div", { class: "work" }, ui.side, ui.main), ui.foot);

/** One message in words, with buttons: what came of something, or what went wrong. */
const say = (text, ...more) => fill(ui.news, text && h("div", { class: "note", role: "alert" }, h("p", null, text), more, iconButton("close", t("知道了"), () => say(null), { class: "icon-btn small" })));

function drawTop() {
  const here = context?.scan?.folder;
  // (which one: where the page has a tab of its own the picture of it isn't in sight)
  const options = [[null, scan ? t("整个扫描：{name}", { name: scanName(scan) }) : t("整个扫描")]];
  if (here) options.push([here, t("当前文件夹：{name}", { name: visible(nameOf(here)) })]);
  if (under && under !== here) options.push([under, visible(nameOf(under))]);
  ui.progress.hidden = !working;
  ui.top.hidden = !context?.scan && !scan;
  fill(ui.top,
    pick(t("看哪里"), options, under, start, "always-list"),
    working ? iconButton("stop", t("停止"), () => working.abort(), null, t("停止")) : iconButton("refresh", t("重新查"), () => start(under), null, t("重新查")),
    iconButton("save", t("把现在的列表存成 CSV"), save, { disabled: !result }, t("存成 CSV")));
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
  fill(ui.tabs, tabs.map(([id, name, n]) => h("button", { type: "button", role: "tab", "aria-controls": "list", "aria-selected": String(id === tab), tabindex: id === tab ? "0" : "-1", onclick: () => go(id), onkeydown: keys }, t(name), h("span", { class: "count" }, String(n ?? 0)))));
  ui.tabs.hidden = !result;
}

function drawSide() {
  const set = (key) => (value) => {
    filter[key] = value;
    shown = ROWS;
    drawList();
  };
  const kinds = byKind((result?.projects ?? []).flatMap((p) => p.items));
  const orMore = (n) => t("{size} 以上", { size: size(n) });
  fill(ui.side,
    !page.snapshot() && pick(t("没动多久"), [[0, t("不限时间")], [30, t("30 天以上没动")], [90, t("90 天以上没动")], [180, t("180 天以上没动")]], filter.idle, set("idle")),
    pick(t("大小"), [[0, t("不限大小")], ...[100 << 20, 2 ** 30, 10 * 2 ** 30].map((n) => [n, orMore(n)])], filter.size, set("size")),
    pick(t("排序"), ORDERS.map(([id, text]) => [id, t(text)]), filter.sort, set("sort"), "list-only"),
    pick(t("类别"), [["", t("全部类别")], ...kinds.map(([k, bytes]) => [k.id, shortName(k), size(bytes), bytes / kinds[0][1]])], filter.kind, set("kind")));
}

// ------------------------------------------------------------------ the lists

const ORDERS = [["size", "最大的在前"], ["idle", "最久没动的在前"], ["name", "按名字排"]];
let part = []; // what is listed now, and
let rows = []; // the rows of the projects in it
const chosen = () => (result ? choose(result.projects, filter) : []);

const TABS = {
  projects: {
    none: "没有找到，或者都被筛掉了。",
    row: projectRow,
    intro(all) {
      const old = all.filter((c) => isIdle(c.project, HALF_A_YEAR)).flatMap((c) => c.items.map((i) => i.path)).filter((p) => !page.inBasket(p));
      return h("div", { class: "intro" },
        h("p", { class: "sum" }, h("strong", null, size(all.reduce((n, c) => n + c.size, 0))), ` ${t("由工具生成，一般能重新生成：{n} 个项目里的 {folders} 个文件夹", { n: all.length, folders: all.reduce((n, c) => n + c.items.length, 0) })}`),
        !page.snapshot() && h("button", { type: "button", class: "ghost", title: t("源码、工具生成的东西和所在的仓库，都半年以上没有写过"), disabled: !dated || !old.length, onclick: () => page.select(old, true) }, t(dated ? "选中半年没动的（{n} 项）" : "选中半年没动的（正在看日期）", { n: old.length })));
    },
    head: () => {
      const by = (sort, text, className) => h("button", { type: "button", class: className, "aria-pressed": String(filter.sort === sort), onclick: () => ((filter.sort = sort), drawSide(), drawList(), ui.list.querySelector(".cols [aria-pressed=true]").focus()) }, t(text), filter.sort === sort && icon("down"));
      return h("div", { class: "cols" }, h("span"), by("name", "项目"), h("span", null, t("里面有什么")), by("idle", "源码上次改动"), by("size", "大小", "right"));
    },
  },
  unsure: { none: "没有拿不准的。", row: unsureRow, intro: () => h("p", { class: "intro quiet" }, t("名字像工具生成的，但没有找到证据，或者里面可能有别的东西。点路径在视图里看看，再决定。")) },
  caches: { none: "这次扫描里没有找到共用的缓存。", row: cacheRow, intro: () => h("p", { class: "intro quiet" }, t("这些是几个项目共用的。要清理，用它们自己的命令：复制到终端里运行。这里不会替你运行，也不建议直接删文件夹。命令清的是你这个用户自己的缓存。")) },
};

function drawList() {
  ui.side.hidden = !result || tab !== "projects";
  if (!result) return fill(ui.list), drawSelection();
  const { none, row, intro, head } = TABS[tab];
  const all = tab === "projects" ? chosen() : [...result[tab]].sort((a, b) => b.size - a.size);
  part = all.slice(0, shown);
  const largest = Math.max(...all.map((x) => x.size));
  const list = part.map((x) => row(x, largest, page));
  rows = tab === "projects" ? list : [];
  const more = all.length - part.length;
  fill(ui.list,
    all.length ? [intro(all), head?.()] : h("p", { class: "intro quiet" }, t(none)),
    h("ul", { class: "rows" }, list),
    more > 0 && h("button", { type: "button", class: "ghost more", onclick: () => ((shown += ROWS), drawList()) }, t("再显示一些（还有 {n} 个）", { n: more })),
    notes().map((n) => h("p", { class: "after quiet" }, n)));
  drawSelection();
}

/** What is ticked, everywhere it shows, without making the lists anew: the keyboard stays where it is. */
function drawSelection() {
  for (const box of ui.list.querySelectorAll("[data-path]")) box.checked = selected.has(box.dataset.path);
  for (const { all, paths } of rows) {
    const n = paths.filter((p) => selected.has(p)).length;
    all.checked = n > 0 && n === paths.length;
    all.indeterminate = n > 0 && n < paths.length;
  }
  const items = result ? [...result.projects.flatMap((p) => p.items), ...result.unsure].filter((i) => selected.has(i.path)) : [];
  // what can be seen now: folders of a project that isn't unfolded show in its box
  const seen = new Set([...rows.flatMap((r) => r.items), ...(tab === "unsure" ? part : [])].map((i) => i.path));
  const hidden = items.filter((i) => !seen.has(i.path)).length;
  const elsewhere = items.filter((i) => placeText(i.place)).length;
  const mine = basket.filter((b) => b.mine).length;
  const room = Math.max(0, MOST_IN_BASKET - mine);
  const many = items.length > room;
  const now = many ? [...items].sort((a, b) => b.size - a.size).slice(0, room) : items;
  ui.foot.hidden = !result || tab === "caches";
  fill(ui.foot,
    h("div", { class: "chosen" },
      h("p", { role: "status" }, items.length ? h("strong", null, t("选了 {n} 项，{size}", { n: items.length, size: size(items.reduce((n, i) => n + i.size, 0)) })) : t("还没有选"), items.length > 0 && h("button", { type: "button", class: "link", onclick: () => page.select([...selected], false) }, t("全部不选"))),
      hidden > 0 && h("p", { class: "quiet" }, t("其中 {n} 项现在看不见：在另一栏、被筛掉了，或者还没有显示出来", { n: hidden })),
      elsewhere > 0 && h("p", { class: "warn" }, t("其中 {n} 项由云盘同步，或者在网络盘上：删了，别处也会删", { n: elsewhere })),
      page.snapshot() ? h("p", { class: "warn" }, t("这是一个快照，不能从这里放进删除篮：重新扫描这个地方，再来勾。")) : many ? h("p", { class: "warn" }, t("一个插件最多往删除篮里放 {n} 项，已经放了 {mine} 项。", { n: MOST_IN_BASKET, mine })) : h("p", { class: "quiet" }, t("放进去还不会删。去删除篮里看一遍，由你决定删不删。")),
      mine > 0 && h("p", { class: "quiet" }, t("删除篮里有 {n} 项是从这里放进去的", { n: mine }), h("button", { type: "button", class: "link", onclick: takeOut }, t("全部取出")))),
    h("button", { type: "button", class: "primary", disabled: !now.length || asking || page.snapshot(), onclick: () => stage(now) }, icon("basket"), asking ? t("等你回答…") : many && room ? t("先放最大的 {n} 项", { n: room }) : t("放进删除篮")));
}

// ------------------------------------------------------------------ what it does

/** Looks through a scan, or a folder of it (`where`). `which`: the scan's id; without one the scan the user
 *  is looking at, or else the one that was looked through before. */
async function start(where, which = null) {
  working?.abort();
  const mine = (working = new AbortController());
  const { signal } = mine;
  under = where;
  result = null;
  notes = () => [];
  dated = false;
  selected.clear();
  say(null);
  for (const draw of [drawTop, drawTabs, drawSide, drawList]) draw();
  try {
    context = await sk.context();
    scan = await finishedScan(signal, which ?? context.scan?.scan_id ?? scan?.scan_id);
    if (!scan) return;
    // (a folder of the scan before this one)
    if (!scan.roots.some((r) => under === r || (under && isInside(under, r)))) under = null;
    drawTop();
    if (page.snapshot()) filter.idle = 0;
    const step = ({ what, done, total }) => {
      if (signal.aborted) return;
      const texts = { find: "正在扫描结果里找…", check: "正在看旁边和里面有什么：{done} / {total}", dates: "正在看源码多久没动：{done} / {total}" };
      ui.status.textContent = t(texts[what], { done, total });
      ui.progress.style.setProperty("--done", total ? done / total : 0);
    };
    result = await look({ tools: sk.tools, scan, under, signal, step });
    await readBasket();
    for (const draw of [drawTabs, drawSide, drawList]) draw();
    const failed = await readDates();
    if (working !== mine) return;
    dated = true;
    const found = result;
    notes = () =>
      [
        found.missed > 0 && t("有 {n} 处没有看成（可能刚被删掉）：和它们有关的不一定全。", { n: found.missed }),
        found.unplaced && t("没有查成这些项目是不是由云盘同步、在不在网络盘上：没有标记的也可能是。"),
        scan.unreadable_folders > 0 && t("扫描时有 {n} 个文件夹读不到，里面有什么、什么时候改的都不知道。", { n: scan.unreadable_folders }),
        failed && t("有的日期没有看成：{why}", { why: signal.aborted ? t("停下来了。") : failed.message }),
        found.cut && t("符合的太多，只看了最大的一部分。选一个小一点的文件夹再查，会更全。"),
        scan.state !== "done" && t("这次扫描没有扫完，没扫到的地方不在这里。"),
        page.snapshot() && t("这是一个快照：写的是那时候的情况，现在可能不一样了，所以不按多久没动来挑。"),
        t("小于 {size} 的没有列出。只看了名字、位置、大小和时间，没有读文件内容。", { size: size(SMALLEST) }),
      ].filter(Boolean);
    drawList();
    ui.status.textContent = "";
  } catch (e) {
    if (working !== mine) return; // started again meanwhile
    ui.status.textContent = "";
    if (signal.aborted) say(t("停下来了。"));
    else say(t(e.code === "PERMISSION_DENIED" ? "没有看扫描的权限：在设置的「插件」页里打开它。" : "没有查完：{why}", { why: e.message }), h("button", { type: "button", class: "ghost", onclick: () => start(under) }, t("再试一次")));
  } finally {
    if (working === mine) working = null;
    drawTop();
  }
}

/** The dates of all projects, each shown as soon as it is known. Without some of them the list is as good
 *  as it was, only those never count as old. → why some are missing, or null */
async function readDates() {
  try {
    await result.dates((p) => {
      const row = rows.find((r) => r.project === p);
      row?.querySelector(".when").replaceWith(whenCell(p, page.snapshot()));
    });
  } catch (e) {
    for (const p of result?.projects ?? []) p.changed ??= null;
    return e;
  }
  return null;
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
      ui.status.textContent = "";
      fill(ui.list, h("div", { class: "empty" }, icon("code", 28), ...(scans.length ? whichScan(scans) : [h("h2", null, t("还没有打开的扫描")), h("p", null, t("先在 SpaceKnife 里扫描你放代码的盘或文件夹，扫完这里会自己开始找。"))])));
      return null;
    }
    if (!isGoing(s)) return s;
    id = s.scan_id;
    ui.status.textContent = t("扫描还没有完，完了就开始找。");
    await new Promise((done) => setTimeout(done, 1000));
    signal.throwIfAborted();
  }
}

const whichScan = (scans) => [
  h("h2", null, t("看哪一个扫描？")),
  h("ul", { class: "scans" }, scans.map((s) => h("li", null, h("button", { type: "button", class: "ghost", onclick: () => start(null, s.scan_id) }, h("span", { class: "text" }, scanName(s)), h("span", { class: "quiet" }, isGoing(s) ? t("正在扫描") : s.source === "snapshot" ? t("快照") : size(s.size_on_disk)))))),
];

async function readBasket() {
  basket = await sk.tools.call("deletion_basket").then((b) => b.items, () => []);
}

/** Takes everything out again that was put in from here, now or earlier; what the user put in stays. */
async function takeOut() {
  try {
    const r = await sk.tools.call("unstage_own");
    basket = r.basket.items;
    drawList();
    say(t("从删除篮里取出了 {n} 项。", { n: r.taken_out.length }));
  } catch (e) {
    say(t("没有取出来：{why}", { why: e.message }));
  }
}

/** The program asks the user first, all of it at once (docs/plugins.md, section 5.4): the page only says
 *  where to look, and waits as long as they take. */
async function stage(items) {
  asking = true;
  drawSelection();
  say(t("程序在问你要不要放：看它的对话框，或者面板最上面的那一条。"));
  try {
    const r = await sk.tools.call("stage_for_deletion", { scan_id: scan.scan_id, paths: items.map((i) => i.path) });
    if (r.basket) basket = r.basket.items;
    const refused = r.refused ?? [];
    // what was not put in stays ticked, for another try
    const kept = new Set(refused.map((x) => x.path));
    for (const i of items) if (!kept.has(i.path)) selected.delete(i.path);
    drawList();
    const covered = Math.max(r.merged ?? 0, r.already_covered ?? 0); // (two names for the same)
    const saidNo = refused.some((x) => SAID_NO.test(x.reason));
    const why = [...refused.map((x) => [x.path, SAID_NO.test(x.reason) ? t("你选过两次「不放」") : x.reason]), ...(r.not_in_scan ?? []).map((p) => [p, t("已经不在扫描里了")])];
    say(
      [
        r.added > 0 ? t("放进删除篮 {n} 项。去那里看一遍，再决定删不删。", { n: r.added }) : t("没有新放进去的。"),
        covered > 0 && t("另有 {n} 项已经在删除篮里了。", { n: covered }),
        saidNo && t("选过两次「不放」的，程序几分钟内不再问，直接当作不放。过几分钟再按，或者在视图里自己把它放进删除篮。勾都还在。"),
      ].filter(Boolean).join(" "),
      why.length > 0 && h("details", { open: true }, h("summary", null, t("{n} 项没有放进去", { n: why.length })), h("ul", null, why.map(([path, reason]) => h("li", null, h("code", null, visible(path)), ` ${reason}`)))),
    );
  } catch (e) {
    const texts = {
      PERMISSION_DENIED: "没有往删除篮里放东西的权限：在设置的「插件」页里打开它。",
      DECLINED: "一项也没有放：你选了「不放」，或者没有回答。勾着的都还在，去掉不要的可以再按。",
      NOT_ASKED_NOW: "你连着几次选了「不放」，程序暂时不再问，一项也没有放。过一会儿再按，或者在视图里自己放进删除篮。勾都还在。",
      BUSY: "程序正在问你别的，答完再放。",
    };
    say(texts[e.code] ? t(texts[e.code]) : t("没有放进去：{why}", { why: e.message }));
  } finally {
    asking = false;
    drawSelection();
  }
}

async function save() {
  const text = tab === "caches" ? cachesAsCsv(result.caches) : listAsCsv(tab === "projects" ? chosen() : [], tab === "unsure" ? result.unsure : []);
  try {
    if (await sk.files.save({ name: `${t("开发者清理")}.csv`, text })) say(t("存好了。"));
  } catch (e) {
    say(e.code === "PERMISSION_DENIED" ? t("没有存文件的权限：在设置的「插件」页里打开它。") : t("没有存好：{why}", { why: e.message }));
  }
}

// ------------------------------------------------------------------ from the program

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
    return say(t("选中的已经不在扫描里了，可能刚被删掉。"), h("button", { type: "button", class: "ghost", onclick: () => start(null) }, t("看整个扫描")));
  }
  await start(where);
}

// back from the basket: some may have been taken out, or deleted
addEventListener("focus", async () => {
  if (!result || working) return;
  const paths = () => basket.map((b) => b.path).join("\n");
  const before = paths();
  await readBasket();
  if (paths() !== before) drawList();
});

context = await sk.context();
setLanguage(context.language);
sk.on("command", command);
sk.on("context", (c) => {
  const [language, open] = [context?.language, context?.scan?.scan_id];
  context = c;
  setLanguage(c.language);
  if (language && language !== c.language) {
    say(null); // it was in the other one
    for (const draw of [drawTabs, drawSide, drawList]) draw();
  }
  drawTop();
  if (c.scan?.scan_id === open || working) return;
  if (!result) start(null);
  else if (c.scan && c.scan.scan_id !== scan.scan_id) say(t("现在打开的是另一个扫描，这里列的还是之前那个。"), h("button", { type: "button", class: "ghost", onclick: () => start(null) }, t("查现在这个")));
});
await null; // (the command that opened the page, if one did, is heard by now)
if (!commanded) start(null);
