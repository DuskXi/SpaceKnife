// The conversation as it is shown: questions, answers with what was looked up in between, what went
// wrong. Only what changed is drawn, once a frame.

import { numbersOf } from "../core/numbers.js";
import { CHART, placesOf } from "../core/charts.js";
import { DESIGN } from "../core/design.js";
import { count, size, t } from "../core/i18n.js";
import { CALC } from "../core/calc.js";
import { callsOf, SHOW, STAGE } from "../core/messages.js";
import { costReason, costWords, sumOf } from "../core/money.js";
import { Paths, samePath, within } from "../core/paths.js";
import { NONE, without } from "../core/quotes.js";
import { SERVICES } from "../core/services.js";
import { chartView } from "./chart.js";
import { fill, h, icon, iconButton, pathLink, stay, straight, visible } from "./dom.js";
import { spoken } from "../core/show.js";
import { Markdown, opinion, sign } from "./markdown.js";
import { explain, whoSaid } from "./problems.js";
import { quoteTags } from "./quotes.js";
import { traced } from "./trace.js";
import { nowOf, stepsOf, stepsView } from "./usage.js";

/** So many small charts are in one card. */
const CARD = 4;

/** Longest tool result shown at once. */
const SHOWN = 20_000;

export class Log {
  /** @param on what the user can do here: `reveal(path, scan)`, `again()`, `edit(message, text)`,
   *  `look(path, scan)`: resolves with what the program knows of an item; `switch(result, args)`: makes a change of the view that was put off; `unstage(result, paths)`: takes out of the Delete basket what a call put there; `act(name, by, error)` (problems.js; `by`: the service and model it went wrong with), `suggest()` (elements for an empty conversation) */
  constructor(on) {
    this.on = on;
    this.element = h("div", { class: "log", role: "log", "aria-live": "off", "aria-label": t("对话"), tabindex: "0" });
    this.element.addEventListener("scroll", () => (this.stuck = this.atEnd()));
    this.chat = null;
    this.stuck = true;
    this.dirty = new Set();
  }

  atEnd() {
    const e = this.element;
    return e.scrollHeight - e.scrollTop - e.clientHeight < 40;
  }

  /** Shows a conversation. `busy()`: whether an answer is on its way. */
  show(chat, busy) {
    this.chat = chat;
    this.busy = busy;
    this.views = new Map();
    /** chart → where it stands: under its call, or where the answer has a place for it */
    this.cards = new WeakMap();
    this.slots = new WeakMap();
    this.placed = new Map();
    this.paths = new Paths();
    for (const m of chat.messages) this.learn(m);
    this.links = { at: this.paths.at, resolve: this.paths.resolve, scan: (p) => this.paths.scanOf(p), open: (p) => this.on.reveal(p, this.paths.scanOf(p)) };
    this.stuck = true;
    this.order();
  }

  /** The paths in what a message brought. */
  learn(m) {
    for (const r of placesOf(m.chart ?? m.looked)) this.paths.add(r.path, r.scan);
    for (const q of m.quotes?.items ?? []) if (q.path) this.paths.add(q.path, q.scan_id);
    const call = m.role === "tool" && m.ok && this.callOf(m);
    if (call) this.paths.take(call, m.text);
  }

  chart(c) {
    // four small ones to a card; more get cards of their own
    if (c.kind === "design" && Array.isArray(c.panels) && c.panels.length > CARD) {
      const n = Math.ceil(c.panels.length / CARD);
      return h("div", { class: "cards" }, Array.from({ length: n }, (_, i) => this.chart({ ...c, title: `${c.title}  ${i + 1}/${n}`, panels: c.panels.slice(i * CARD, (i + 1) * CARD), ...(i < n - 1 && { missed: undefined }) })));
    }
    const view = chartView(c, (path, scan) => this.on.reveal(path, scan));
    view.pick?.(this.selected?.path, this.selected?.scan);
    return view;
  }

  /** The chart an answer has a place for, by its title, or the next one that has none; the place under its
   *  call is empty then. `only`: by its title. Null when there is none. */
  place(title, m, only = false) {
    const { messages } = this.chat;
    const end = messages.indexOf(m);
    const from = messages.slice(0, end).findLastIndex((x) => x.role === "user" || x.role === "more");
    const all = messages.slice(from + 1, end).map((x) => x.chart).filter((c) => c?.kind === "design" || c?.rows);
    // (an estimate in a title says so since)
    const bare = (x) => String(x ?? "").toLowerCase().replace(/[\s\p{P}\p{S}]|\u7ea6|about/gu, "");
    const key = `${m.id} ${title}`;
    const same = (x) => bare(x) !== "" && bare(x) === bare(title);
    const chart = this.placed.get(key) ?? all.find((c) => same(c.title)) ?? all.find((c) => c.panels?.some((p) => same(p.title))) ?? (only ? null : all.find((c) => !this.slots.has(c)));
    if (!chart) return null;
    // (once is enough: some name the chart, and further down a panel of it)
    if ([...this.placed].some(([k, c]) => c === chart && k !== key && k.startsWith(`${m.id} `))) return h("span", { hidden: true });
    this.placed.set(key, chart);
    const slot = h("div", null, this.chart(chart));
    this.slots.set(chart, slot);
    const card = this.cards.get(chart);
    if (card) fill(card, null);
    return slot;
  }

  /** What is selected on the map: its row in every chart stands out. */
  pick(path, scan) {
    if (path === this.selected?.path && scan === this.selected?.scan) return;
    this.selected = { path, scan };
    for (const f of this.element.querySelectorAll(".chart")) f.pick?.(path, scan);
  }

  callOf(tool) {
    for (const m of this.chat.messages) if (m.role === "assistant") for (const c of callsOf(m)) if (c.id === tool.call) return c;
    return null;
  }

  /** Something in a message changed (or it is new). */
  changed(m) {
    if (m.role === "tool") {
      if (!m.state) this.learn(m);
      // drawn with the call it belongs to
      m = this.chat.messages.slice(0, this.chat.messages.indexOf(m)).findLast((x) => x.role === "assistant");
    }
    if (m) this.dirty.add(m.id);
    this.soon();
  }

  soon() {
    if (this.queued) return;
    this.queued = true;
    // (a hidden page gets no frames; a timer catches up now and then)
    const run = () => {
      if (!this.queued) return;
      this.queued = false;
      const began = performance.now();
      this.draw();
      this.cost = performance.now() - began;
    };
    // what took long to draw is drawn less often: the page has to answer in between
    if (this.cost > 30) setTimeout(run, Math.min(2000, this.cost * 5));
    else {
      requestAnimationFrame(run);
      setTimeout(run, 500);
    }
  }

  draw() {
    const { messages } = this.chat;
    if (messages.some((m) => m.role !== "tool" && !this.views.has(m.id)) || [...this.views.keys()].some((id) => !messages.some((m) => m.id === id))) return this.order();
    for (const id of this.dirty) this.views.get(id)?.update();
    this.dirty.clear();
    this.ends();
    this.follow();
  }

  /** Something moved, though no message changed. */
  tick() {
    const last = this.chat?.messages.findLast((m) => m.role === "assistant");
    // (only at the step that goes on)
    if (this.ticked && this.ticked !== last?.id) this.views?.get(this.ticked)?.tick?.(null);
    this.ticked = last?.id;
    this.views?.get(last?.id)?.tick?.(nowOf(this.chat.live));
    this.follow();
  }

  follow() {
    if (this.stuck) this.element.scrollTop = this.element.scrollHeight;
  }

  /** All messages in their places; those that are there already are kept. */
  order() {
    const { messages, summary } = this.chat;
    if (!messages.length) {
      this.views.clear();
      fill(this.element, this.on.suggest());
      return;
    }
    const kids = [];
    for (const m of messages) {
      if (m.role === "tool") continue;
      let v = this.views.get(m.id);
      if (!v) {
        v = m.role === "user" ? new Question(m, this) : m.role === "more" ? more() : new Answer(m, this);
        this.views.set(m.id, v);
      }
      v.update();
      kids.push(v.element);
      if (summary?.upTo === m.id || messages.some((x) => x.role === "tool" && x.id === summary?.upTo && idsOf(m).includes(x.call))) kids.push(this.fold(summary));
    }
    for (const id of [...this.views.keys()]) if (!messages.some((m) => m.id === id)) this.views.delete(id);
    stay(this.element, kids);
    this.dirty.clear();
    this.ends();
    this.follow();
  }

  fold(s) {
    return h(
      "details",
      { class: "summary" },
      h("summary", null, t("以上的内容压缩成了摘要，之后发给模型的是摘要")),
      s.skipped ? h("p", { class: "muted" }, t("最前面的 {n} 条太长，摘要里也没有包含。", { n: s.skipped })) : null,
      h("div", { class: "plain" }, s.text),
    );
  }

  /** What stands under the last answer of each question: how long it took, "again". */
  ends() {
    const { messages } = this.chat;
    const shown = messages.filter((m) => m.role !== "tool");
    shown.forEach((m, i) => {
      if (m.role !== "assistant") return;
      const last = !["assistant", "more"].includes(shown[i + 1]?.role);
      this.views.get(m.id)?.end(last ? this.turn(m) : null, i === shown.length - 1);
    });
  }

  /** The answers to one question together. */
  turn(last) {
    const { messages } = this.chat;
    const from = messages.slice(0, messages.indexOf(last)).findLastIndex((m) => m.role === "user");
    const all = messages.slice(from + 1, messages.indexOf(last) + 1).filter((m) => m.role === "assistant");
    const sum = (k) => all.reduce((n, m) => n + (m.usage?.[k] ?? 0), 0);
    return { last, output: sum("output"), input: sum("input"), cost: sumOf(all.map((m) => m.cost)), usage: all, unsure: all.flatMap((m) => m.unsure ?? []), loose: all.some((m) => Object.values(m.numbers ?? {}).includes("unknown")), spent: all.some((m) => m.spent) };
  }
}

/** Where the plugin asked for the charts that an open question calls for and the answer didn't have. */
const more = () => ({ element: h("p", { class: "more muted small", title: t("这样的问题用图看得更清楚。刚才的回答里没有按用途分的图，插件请模型补一次；不想要就点停止。") }, icon("chart", 14), t("再补几张图")), update() {} });

const idsOf = (m) => (m.role === "assistant" ? callsOf(m).map((c) => c.id) : []);

class Question {
  constructor(m, log) {
    this.m = m;
    this.log = log;
    this.listed = false;
    this.element = h("article", { class: "question", "aria-label": t("你") });
  }

  update() {
    if (this.editing) return;
    const { m } = this;
    const place = m.view && (m.view.selected || m.view.folder);
    const drive = m.view?.drive && h("div", { class: "place", title: visible(m.view.drive) }, h("bdi", { dir: "ltr" }, visible(m.view.drive)));
    const filter = m.view?.filter && t("过滤：{filter}", { filter: visible(m.view.filter) });
    const key = JSON.stringify([m.text, !!m.data, this.listed]);
    if (key === this.key) return;
    this.key = key;
    fill(
      this.element,
      h("div", { class: "bubble" }, h("div", { class: "plain" }, m.text), m.quotes && quoteTags(m.quotes, this.log.on, { open: this.listed, toggle: () => ((this.listed = !this.listed), this.update(), this.element.querySelector(".quotes [aria-expanded]")?.focus()) }), drive, place && pathLink(place, `${t("提问时在看这里")}${t("：")}${place}`, () => this.log.on.reveal(place, m.view.scan_id), { class: "place path" }, false), filter && h("div", { class: "place", title: filter }, h("bdi", null, filter))),
      h("div", { class: "tools" }, iconButton("edit", t("改了再问"), () => this.edit())),
      m.data !== undefined &&
        h("details", { class: "call" }, h("summary", null, icon("search", 14), h("span", { class: "what" }, m.data ? t("这个模型不会用工具：SpaceKnife 先查好了再问") : t("这个模型不会用工具，现在也没有打开的扫描"))), m.data && h("pre", { tabindex: "0" }, m.data)),
    );
  }

  edit() {
    if (this.log.busy()) return;
    this.editing = true;
    const box = h("textarea", { class: "field", rows: "3", "aria-label": t("改了再问"), value: this.m.text });
    // what goes along again, to be seen and taken out
    let quotes = this.m.quotes ?? NONE;
    let open = false;
    const tags = h("div", { class: "quoted" });
    const show = () => fill(tags, quoteTags(quotes, { ...this.log.on, remove: (q) => ((quotes = q ? without(quotes, q) : NONE), show(), box.focus()) }, { open, toggle: () => ((open = !open), show()) }));
    show();
    const close = () => {
      this.editing = false;
      this.key = null;
      this.update();
    };
    const send = () => {
      const text = box.value.trim();
      if (!text) return;
      this.editing = false;
      this.log.on.edit(this.m, text, quotes);
    };
    box.addEventListener("keydown", (e) => {
      if (e.isComposing) return;
      if (e.key === "Escape") (e.preventDefault(), close());
      if (e.key === "Enter" && !e.shiftKey) (e.preventDefault(), send());
    });
    fill(this.element, h("div", { class: "editing" }, tags, box, h("p", { class: "muted small" }, t("这个问题后面的内容会换成新的回答。")), h("div", { class: "row" }, h("button", { type: "button", class: "primary", onclick: send }, t("发送")), h("button", { type: "button", class: "ghost", onclick: close }, t("取消")))));
    box.focus();
  }
}

class Answer {
  constructor(m, log) {
    this.m = m;
    this.log = log;
    this.body = h("div", { class: "parts" });
    this.under = h("div");
    this.foot = h("div", { class: "foot" });
    // what goes on right now: it changes all the time, so it is not read out
    this.now = h("p", { class: "live muted small", hidden: true, "aria-live": "off" });
    this.element = h("article", { class: "answer", "aria-label": m.by.model || t("回答") }, this.body, this.under, this.now, this.foot);
    /** what stands for each part */
    this.parts = [];
  }

  update() {
    const { m } = this;
    const going = m.stop === "";
    m.parts.forEach((p, i) => {
      let v = this.parts[i];
      if (!v || v.type !== p.type || (p.type === "call" && v.id !== p.id)) {
        for (const x of this.parts.splice(i)) x.element.remove();
        v = p.type === "text" ? new Text(this.log) : p.type === "thinking" ? new Thinking() : new Call(p, this.log);
        this.parts.push(v);
        this.body.append(v.element);
      }
      v.update(p, going && i === m.parts.length - 1, m);
    });
    for (const x of this.parts.splice(m.parts.length)) x.element.remove();
    if (m.chart && !this.under.firstChild) fill(this.under, this.log.chart(m.chart));
    this.element.classList.toggle("going", going);
  }

  /** The numbers that move while it comes; null: nothing does any more. */
  tick(now) {
    const words = this.m.loading || this.m.waiting ? "" : (now?.words ?? "");
    if (this.now.textContent !== words) this.now.textContent = words;
    this.now.hidden = !words;
    const last = this.parts.at(-1);
    if (last?.type === "thinking") last.pace(now?.speed ?? "");
  }

  /** `turn`: this is the last answer to its question; `latest`: the last in the conversation. */
  end(turn, latest) {
    const { m, log } = this;
    const busy = latest && log.busy();
    const key = JSON.stringify([!!turn, latest, busy, m.stop, m.error, m.waiting, m.loading, m.left, m.partly, m.parts.length > 0, turn?.output, turn?.cost, turn?.unsure, turn?.loose, turn?.spent, this.told]);
    if (key === this.key) return;
    this.key = key;
    const kids = [];
    if (m.waiting) kids.push(h("p", { class: "muted small", role: "status" }, t("对方太忙，{n} 秒后再试…", { n: Math.max(1, Math.round((m.waiting.until - Date.now()) / 1000)) })));
    else if (busy && m.stop === "" && !m.parts.length) kids.push(h("p", { class: "wait", role: "status" }, h("span", { class: "dots", "aria-hidden": "true" }), m.loading ? t("Ollama 在载入模型。大的模型第一次要一两分钟，载入以后就快了…") : ""));
    if (m.error) kids.push(this.problem(m.error, latest && !busy));
    else if (m.stop === "cut" && !busy) kids.push(this.problem({ kind: m.parts.length ? "cut" : "unanswered" }, latest));
    else if (m.stop === "stopped") kids.push(h("p", { class: "muted small" }, t("你停下了它")));
    else if (m.stop === "length") kids.push(h("p", { class: "note" }, t("写到长度上限，停在了这里。")));
    else if (m.stop === "refused") kids.push(h("p", { class: "note" }, t("模型拒绝回答这个问题。")));
    else if (m.stop === "rounds" && !busy) kids.push(h("div", { class: "note" }, h("p", null, t("已经查了很多步，先停下来。要接着查吗？")), latest && h("button", { type: "button", class: "ghost", onclick: () => log.on.act("go_on") }, t("接着查"))));
    else if (m.stop === "end" && !m.parts.some((p) => p.type === "text" && p.text.trim())) kids.push(h("p", { class: "note" }, t("它没有写出回答。再问一次，或者换一个模型。")));
    if (turn && !busy && m.partly != null) kids.push(h("p", { class: "muted small" }, t("这个模型只有 {n}% 在显存里，其余由处理器算，所以慢。别的程序占着显存的话，先关掉它们；也可以换小一点的模型，或者把上下文设短一些。", { n: Math.round(100 * m.partly) })));
    if (turn && !busy && m.left) kids.push(h("p", { class: "muted small" }, t("上下文不够长，前面查到的 {n} 份结果后来没有再带上，回答可能漏了东西。在设置里把上下文设长一些会好。", { n: m.left })));
    // each thing it says once, however many paths it is said of; what to keep comes first
    const rank = (u) => (u.cleanup === "keep" ? 0 : u.what ? 1 : 2);
    const said = new Map((turn?.unsure ?? []).toSorted((a, b) => rank(a) - rank(b)).map((u) => [opinion(u), u]));
    for (const [words, u] of said) kids.push(h("p", { class: "muted small unsure-note" }, sign(u), " ", words, t("。删之前自己看一眼。")));
    if (turn?.spent && !busy) kids.push(h("p", { class: "muted small" }, t("这个回答问 SpaceKnife 的次数或画的图到了上限，后面的没有再做。")));
    if (turn?.loose && !busy) kids.push(h("p", { class: "muted small unsure-note" }, t("带「?」的数是模型自己写的，没有和扫描核对上。")));
    if (turn && !busy && m.stop && (turn.output || m.parts.length)) {
      const steps = stepsOf(turn.usage);
      const { words, rows } = steps;
      const text = [m.by.model, ...words].join(" · ");
      this.turned = [turn, latest];
      // (what is said above it comes later, when it has been checked)
      const row = JSON.stringify([text, rows.length, turn.cost, latest && !m.error]);
      if (this.row !== row) {
        this.row = row;
        const took = rows.length ? h("button", { type: "button", class: "took", title: t("看每一步"), onclick: () => ((this.told = !this.told), this.end(...this.turned)) }, text) : text;
        this.last = h("div", { class: "end" }, h("span", { class: "muted small" }, took, turn.cost && [text && " · ", h("span", { class: "cost", tabindex: "0", title: this.why(turn) }, costWords(turn.cost))]), latest && !m.error && iconButton("refresh", t("重新回答"), () => log.on.again()));
      }
      this.last.querySelector(".took")?.setAttribute("aria-expanded", String(!!this.told));
      kids.push(this.last);
      if (this.told && rows.length) kids.push(stepsView(steps));
    }
    stay(this.foot, kids);
  }

  /** What a cost is made of. */
  why({ usage }) {
    const sum = (k) => usage.reduce((n, m) => n + (m.usage?.[k] ?? 0), 0);
    const [input, cached, written, output] = ["input", "cached", "written", "output"].map(sum);
    const how = new Set(usage.filter((m) => m.cost).map((m) => costReason(m.cost)));
    return [t("没缓存的输入 {a}，从缓存读 {b}，写进缓存 {c}，输出 {d} token（想的过程也算输出）。", { a: count(input - cached - written), b: count(cached), c: count(written), d: count(output) }), usage.some((m) => m.cost?.least) && t("有的请求停在半路，或者服务没有报用量，实际会更多。"), ...how].filter(Boolean).join("\n");
  }

  problem(p, can) {
    const { title, help, actions } = explain(p, this.m.by);
    const NAMES = {
      retry: t("再试一次"),
      send_on: t("发过去"),
      ask_new: t("开新对话问"),
      address: SERVICES[this.m.by.service]?.fixed ? t("去勾上…") : t("去填地址"),
      key: t("去填密钥"),
      model: t("选模型"),
      settings: t("打开设置"),
      summarise: t("压缩后继续"),
      new: t("新对话"),
    };
    return h(
      "div",
      { class: "problem", role: "alert" },
      h("p", { class: "strong" }, icon("warning", 14), title),
      help && h("p", null, help),
      whoSaid(p) && h("p", { class: "said" }, whoSaid(p)),
      can && h("div", { class: "row" }, actions.map((a, i) => h("button", { type: "button", class: i ? "ghost" : "primary", onclick: () => this.log.on.act(a, this.m.by, this.m.error) }, NAMES[a]))),
    );
  }
}

class Text {
  type = "text";
  constructor(log) {
    this.log = log;
    this.md = new Markdown(log.links);
    this.element = this.md.element;
  }
  update(p, _going, m) {
    const marks = JSON.stringify([m.unsure ?? [], m.numbers ?? {}]);
    if (p.text === this.text && marks === this.marks) return;
    const again = marks !== (this.marks ?? "[[],{}]");
    this.text = p.text;
    this.marks = marks;
    this.md.unsure = new Map((m.unsure ?? []).map((u) => [u.path, u]));
    this.md.numbers = m.numbers ?? {};
    this.md.links = { ...this.log.links, chart: (title, only) => this.log.place(title, m, only) };
    if (again) this.md.again(p.text);
    else this.md.update(p.text);
  }
}

class Thinking {
  type = "thinking";
  constructor() {
    this.text = h("div", { class: "plain" });
    this.head = h("span", { class: "what" });
    this.speed = h("span", { class: "speed", "aria-live": "off" });
    this.element = h("details", { class: "thinking" }, h("summary", null, icon("thought", 14), this.head, this.speed), this.text);
  }
  pace(words) {
    if (this.speed.textContent !== words) this.speed.textContent = words;
  }
  update(p, going) {
    this.head.textContent = going ? t("正在想…") : t("想的过程");
    if (!going) this.pace("");
    const text = straight(p.text);
    if (text !== this.text.textContent) this.text.textContent = text;
    this.element.hidden = !p.text && !going;
  }
}

/** What a tool call does, for people. */
/** What a change of the view is about, in the words of the window. */
function viewWords(a) {
  const visual = { treemap: t("矩形树图"), flame: t("火焰图"), polar: t("火焰-极坐标图") }[a.visual];
  const colors = { type: t("按类别配色"), age: t("按时间配色"), branch: t("按分支配色"), flat: t("扁平配色") }[a.colors];
  const marked = [a.highlight].flat().filter((x) => typeof x === "string").length;
  return [a.back === true && t("换回原来的样子"), visual, typeof a.path === "string" && a.path, marked > 0 && t("标出 {n} 项", { n: count(marked) }), a.depth && t("画 {n} 层", { n: a.depth }), colors, typeof a.filter === "string" && (a.filter ? t("过滤：{filter}", { filter: a.filter }) : t("清掉过滤")), a.point_at && t("指出界面上的一处")].filter(Boolean);
}

/** @param chart what it drew: the words a model chose stand here only as they stand on the chart, after they were checked */
function describeCall(c, chart = null) {
  const a = c.args ?? {};
  const list = (v) => (Array.isArray(v) ? v.join(t("、")) : (v ?? ""));
  const here = a.path || t("整个扫描");
  switch (c.name) {
    case "describe":
      return t("看 {path}", { path: here });
    case "list_children":
      return t("列出 {path} 里有什么", { path: here });
    case "find":
      return t("查找 {query}", { query: a.query ?? "" });
    case "cleanup_candidates":
      return t("找认得出、能清理的文件夹");
    case "list_scans":
      return t("看打开着哪些扫描");
    case "scan":
      return t("扫描 {path}", { path: list(a.paths) });
    case "scan_status":
      return t("看扫描到哪了");
    case "list_drives":
      return t("看有哪些盘");
    case "list_snapshots":
      return t("看保存的快照");
    case "open_snapshot":
      return t("打开快照 {path}", { path: a.path ?? "" });
    case "close_scan":
      return t("关掉它打开的扫描");
    case "compare_folders":
      return t("对比 {a} 和 {b}", { a: a.left_path ?? "", b: a.right_path ?? "" });
    case "stage_for_deletion":
      return t("放进删除篮");
    case CHART:
      return t("画图");
    case DESIGN:
      if (a.numbers_only === true || a.numbers_only === "true") return t("只看数，不画");
      return [t("画图"), typeof chart?.title === "string" && chart.title].filter(Boolean).join(" · ");
    case SHOW:
      return [t("切换视图"), ...viewWords(a)].join(" · ");
    case "unstage_own":
      return t("从删除篮里取出它放的");
    case CALC:
      return [t("算一算"), ...[a.formulas].flat().slice(0, 3).map((x) => String(x?.name ?? x ?? "").split(/[=＝:：]/)[0].trim()).filter((x) => !numbersOf(x).length)].filter(Boolean).join(" · ");
    case "deletion_basket":
      return t("看删除篮里有什么");
    default:
      return t("调用 {name}", { name: c.name });
  }
}

class Call {
  type = "call";
  constructor(c, log) {
    this.id = c.id;
    this.log = log;
    this.head = h("span", { class: "what" });
    this.state = h("span", { class: "state" });
    this.icon = h("span", { class: "sign" });
    this.more = h("div", { class: "more" });
    this.card = h("div");
    this.box = h("details", { class: "call" }, h("summary", null, this.icon, this.head, this.state), this.more);
    this.box.addEventListener("toggle", () => this.open());
    this.element = h("div", null, this.box, this.card);
  }

  update(c, _going, m) {
    const { messages } = this.log.chat;
    const result = messages.slice(messages.indexOf(m) + 1).find((x) => x.role === "tool" && x.call === c.id) ?? null;
    const writing = m.stop === "" && !result;
    const key = JSON.stringify([c.name, writing ? 0 : c.args, writing, result?.state, result?.text.length, result?.staged, !!result?.chart, result?.chart?.unsure?.length, result?.later, m.stop]);
    if (key === this.key) return;
    this.key = key;
    this.call = c;
    this.result = result;
    const name = result?.as ?? c.name;
    this.head.textContent = writing ? t("准备查…") : visible(describeCall({ ...c, name }, result?.chart));
    this.head.title = this.head.textContent;
    const state = result?.state ?? (result ? (result.ok ? "ok" : "failed") : writing ? "running" : "none");
    this.box.dataset.state = state;
    fill(this.icon, icon({ [STAGE]: "basket", [CHART]: "chart", [DESIGN]: "chart", [SHOW]: "target" }[name] ?? "search", 14));
    this.state.textContent = { running: name === "scan" ? t("在扫描，或者在等你答应") : name === STAGE ? t("在等你决定") : "…", failed: result?.declined ? t("你没让") : result?.unasked ? t("这会儿没有问你") : t("没成"), none: t("没有做") }[state] ?? (result?.cut ? t("只取了一部分") : result?.later === false ? t("没有切") : "");
    if (result?.chart) this.log.cards.set(result.chart, this.card);
    // (where the answer has a place for it, it stands there)
    const slot = result?.chart && this.log.slots.get(result.chart);
    if (slot) fill(slot, this.log.chart(result.chart));
    const told = (Array.isArray(result?.calc) ? result.calc : []).filter((x) => x.said?.length);
    const sums = told.length > 0 && h("div", { class: "card" }, told.map((x) => h("p", { class: "muted small" }, visible(String(x.name)), t("："), x.said.map(visible).join(t("。")))));
    fill(this.card, slot ? null : sums ? sums : result?.chart ? this.log.chart(result.chart) : result?.later ? this.later() : result?.unasked ? this.unasked() : name === STAGE && result && !result.state ? this.staged() : null);
    this.shown = false;
    this.open();
  }

  open() {
    if (!this.box.open || this.shown) return;
    this.shown = true;
    const { call, result } = this;
    const pretty = (text) => {
      try {
        return JSON.stringify(JSON.parse(text), null, 2);
      } catch {
        return text;
      }
    };
    const got = result?.text ? pretty(result.text) : "";
    fill(
      this.more,
      h("p", { class: "muted small" }, t("调用的工具和参数")),
      h("pre", { tabindex: "0" }, straight(`${call.name} ${JSON.stringify(call.args ?? {}, null, 2)}`)),
      got && h("p", { class: "muted small" }, result.cut ? t("交给模型的结果（太长，省去了 {n} 项）", { n: count(result.cut) }) : t("交给模型的结果")),
      got && h("pre", { tabindex: "0" }, straight(got.length > SHOWN ? `${got.slice(0, SHOWN)}\n…` : got)),
    );
  }

  list(paths) {
    return h("ul", { class: "paths" }, paths.map((p) => h("li", null, traced(pathLink(p, t("在视图里定位"), () => this.log.on.reveal(p, this.call.args.scan_id)), () => ({ scan_id: this.call.args.scan_id, paths: [p] })))));
  }

  get paths() {
    const p = this.call.args?.paths;
    return (Array.isArray(p) ? p : [p]).filter((x) => typeof x === "string");
  }

  /** The program did not ask, since they said no several times just before. */
  unasked() {
    return h("div", { class: "card" }, h("p", null, this.call.name === "scan" ? t("你刚才连着几次说不，所以 SpaceKnife 这会儿没有问你，也没有扫。想扫的话，自己在开始页点。") : t("你刚才连着几次说不，所以 SpaceKnife 这会儿没有问你，也没有放。想放的话，自己在图上放进删除篮。")));
  }

  /** What went into the basket and is in none of the items the user attached to their question. */
  beside(paths) {
    const { messages } = this.log.chat;
    const asked = messages.slice(0, messages.indexOf(this.result)).findLast((m) => m.role === "user");
    if (!asked?.quotes || !paths) return 0;
    return paths.filter((p) => !asked.quotes.items.some((q) => samePath(p, q.path) || within(p, q.path))).length;
  }

  /** A change of the view that was not made, since the user was busy there. */
  later() {
    const { note } = spoken(this.call.args);
    const says = typeof note === "string" && note.trim() && h("p", { class: "muted small" }, t("切过去以后，图上方会写：{note}", { note: visible(note.trim()) }));
    return h("div", { class: "card" }, h("p", null, t("没有动那边的画面：你正在用它，或者它这会儿不在最前面。")), says, h("div", { class: "row" }, h("button", { type: "button", class: "ghost", onclick: () => void this.log.on.switch(this.result, this.call.args) }, t("切过去"))));
  }

  /** Out of the basket again: only what this plugin put there, the program sees to that. */
  takeOut(paths) {
    const b = h("button", { type: "button", class: "ghost", onclick: () => ((b.disabled = true), void this.log.on.unstage(this.result, paths).finally(() => (b.disabled = false))) }, t("取出来"));
    return h("div", { class: "row" }, b);
  }

  /** What became of it, as the program said (agent.js, stagedOf). */
  staged() {
    const { result } = this;
    const s = result.staged;
    if (s?.none) return h("div", { class: "card" }, h("p", { class: "strong" }, t("没有放进删除篮")));
    if (s?.unknown) return h("div", { class: "card" }, h("p", { class: "strong" }, t("停下的时候，这几项可能已经放进删除篮了")), h("p", null, t("看一眼删除篮。还没有删除任何东西。")), this.list(this.paths), this.takeOut(this.paths));
    if (!s) {
      let error = "";
      try {
        error = JSON.parse(result.text).error ?? "";
      } catch {}
      if (result.misused) error = t("模型这一步写得不对，所以什么都没有放。它可以再试一次，你也可以自己在图上放。");
      return result.declined ? null : h("div", { class: "card" }, h("p", { class: "strong" }, t("没有放进删除篮")), error && h("p", { class: "muted" }, error));
    }
    if (s.out) {
      return h(
        "div",
        { class: "card" },
        s.out.length > 0 && [h("p", { class: "strong" }, t("取出来了 {n} 项，不在删除篮里了", { n: count(s.out.length) })), this.list(s.out)],
        s.over?.length > 0 && [h("p", { class: "strong" }, t("装着它的文件夹还在删除篮里，会连它一起删：")), this.list(s.over), h("p", { class: "muted small" }, t("要留下它，就在删除篮里把那个文件夹取出来。"))],
        s.left?.length > 0 && [h("p", { class: "strong" }, t("还有 {n} 项没能取出来，仍在删除篮里", { n: count(s.left.length) })), this.list(s.left), h("p", { class: "muted small" }, t("也可以在删除篮里自己取出来。")), this.takeOut(s.left)],
        !s.out.length && !s.left?.length && !s.over?.length && [h("p", { class: "strong" }, t("删除篮里没有它放的这几项")), this.list(s.inside ?? this.paths)],
      );
    }
    const some = s.added + s.before > 0;
    const beside = this.beside(s.inside);
    return h(
      "div",
      { class: "card" },
      s.added > 0 && h("p", { class: "strong" }, t("放进删除篮 {n} 项，还没有删除任何东西", { n: count(s.added) })),
      s.before > 0 && h("p", null, t("{n} 项本来就在里面", { n: count(s.before) })),
      !some && h("p", { class: "strong" }, t("没有放进删除篮")),
      some && (s.inside ? this.list(s.inside) : h("p", { class: "muted small" }, t("具体是哪些，看删除篮。"))),
      beside > 0 && h("p", { class: "doubtful" }, t("其中 {n} 项不在你引用的里面。", { n: count(beside) })),
      some && h("p", { class: "muted small" }, t("删不删由你在删除篮里决定。")),
      s.added > 0 && this.takeOut(s.inside ?? this.paths),
      s.refusedCount > 0 && [h("p", { class: "strong" }, t("{n} 项没有放", { n: count(s.refusedCount) })), h("ul", { class: "paths" }, s.refused.map((x) => h("li", null, h("bdi", { class: "mono" }, visible(x.path)), h("span", { class: "muted" }, ` ${x.reason}`))))],
      s.missing.length > 0 && h("p", { class: "muted small" }, t("{n} 项不在这次扫描里", { n: count(s.missing.length) })),
    );
  }
}
