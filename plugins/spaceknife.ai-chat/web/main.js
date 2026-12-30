// The AI assistant of SpaceKnife. This file puts the pieces together: the conversation that is open,
// the ones that are being answered, the three pages (conversation, list, settings), the commands.
//
// It has the interface every plugin has (docs/plugins.md, section 5) and nothing else. What it sends,
// keeps, and can do at worst is written down in docs/plugin-ai-chat.md.

import { unplaced } from "./core/quotes.js";
import { run, summarise } from "./core/agent.js";
import { chats, titleOf } from "./core/chats.js";
import { config } from "./core/config.js";
import { netProblem } from "./core/errors.js";
import { asJson, asText } from "./core/exports.js";
import { setLanguage, short, size, t } from "./core/i18n.js";
import { doubt } from "./core/doubt.js";
import { callsOf, SHOW, userMessage } from "./core/messages.js";
import { asWritten } from "./core/home.js";
import { nameOf, samePath, within } from "./core/paths.js";
import { spoken } from "./core/show.js";
import { costWords, spending } from "./core/money.js";
import { prices } from "./core/prices.js";
import { factsOf, forget, goesTo, limitOf, list, listed, newTo, SERVICES } from "./core/services.js";
import { doing, ready, say } from "./core/busy.js";
import { Composer } from "./ui/composer.js";
import { fill, h, icon, iconButton, refill, visible } from "./ui/dom.js";
import { History } from "./ui/history.js";
import { Log } from "./ui/log.js";
import { explain, placeName } from "./ui/problems.js";
import { Settings } from "./ui/settings.js";
import { follow } from "./ui/trace.js";

// how the user got where the keyboard is (style.css)
for (const [type, by] of [["pointerdown", "pointer"], ["keydown", "keys"]]) document.addEventListener(type, () => (document.documentElement.dataset.by = by), true);

/** Conversations being answered: id → `{ chat, stop }`. */
const going = new Map();
let context = null;
try {
  context = await sk.context();
  setLanguage(context.language);
  say({ text: t("在读对话") });
  document.title = t("AI 助手");
  await Promise.all([config.load(), chats.load(), prices.load(), spending.load()]);
} catch (e) {
  // It ends here: going on without what is stored, the next thing saved would take its place.
  if (!context) setLanguage(navigator.language);
  document.body.append(
    h("div", { class: "empty unopened", role: "alert" }, h("h2", null, t("AI 助手没能打开")), h("p", null, visible(String(e?.message ?? e))), h("p", { class: "muted small" }, t("存着的对话和设置都没有动。")), h("button", { type: "button", onclick: () => location.reload() }, t("再试一次"))),
  );
  say(null);
  ready();
  throw e;
}

let chat = chats.make();
let page = "chat";
let note = "";
let noteTimer = 0;
/** Where a question would go now (services.js, goesTo). */
let place = null;
/** Since when the user can read that a conversation would go to a new place: "<id> <place>" → when. */
const shown = new Map();
/** The one that says so right now; "": none does. */
let notice = "";
/** Counted from when it is drawn: a page that hangs, or is hidden, shows nothing yet. And only if it is still there then. */
const drawn = (key) => requestAnimationFrame(() => setTimeout(() => notice === key && !shown.has(key) && shown.set(key, Date.now())));
/** How long that has to have stood there before a question counts as asked with it in mind. */
const READ = 700;
/** Conversations the user deleted: whatever is still under way with one, it is not stored again. */
const deleted = new Set();
const said = h("div", { class: "sr-only", role: "status" });

// ------------------------------------------------------------------ the pages

const log = new Log({ reveal, again, edit, act, suggest, unstage, switch: switchView });
config.failed = (e) => {
  const words = t("设置没能存下来，关掉面板再打开又是原来的：{why}", { why: e.message });
  tell(words);
  // (that stands above the box where one writes, which isn't there now)
  if (page !== "chat") void sk.toast(words)?.catch?.(() => undefined);
};
const placed = (off) => {
  // (kept at once: closing the panel must not turn it on again)
  void config.set({ without: off }, (e) => tell(off ? t("「不带位置」没能存下来，关掉面板再打开又会带上：{why}", { why: e.message }) : t("没能存下来：{why}", { why: e.message })));
  if (!chat.messages.length) log.order();
};
const composer = new Composer({ send: (text, view, quotes) => send(text, view, "", quotes), reveal, stop: () => going.get(chat.id)?.stop.abort(), models, summarise: () => void shorten(), placed }, config.settings.without);
const history = new History({
  current: () => chat.id,
  going: (id) => going.has(id),
  stop: (id) => going.get(id)?.stop.abort(),
  open: async (id) => (await show(id), open("chat")),
  rename: async (id, title) => {
    if (chat.id === id) Object.assign(chat, { title, named: true });
    await kept(chats.rename(id, title));
    head();
  },
  remove: async (id) => {
    await finish([id]);
    await kept(chats.remove(id));
    if (chat.id === id) fresh();
    history.show();
  },
  save: (id, kind) => void save(id, kind),
});
/** Something about where questions go was chosen. */
function changed() {
  forget();
  void whither();
  state();
  // what an empty conversation offers depends on whether there is a model
  if (!chat.messages.length) log.order();
}
const settings = new Settings({
  changed,
  pulling: () => state(),
  cleared: async () => {
    await finish([...going.keys(), ...saving.keys(), ...chats.list.map((e) => e.id), chat.id]);
    await kept(chats.clear());
    await sk.store.delete("open").catch(() => undefined);
    fresh();
    void settings.show();
  },
});

const header = h("header", { class: "bar-top" });
const main = h("main", null, log.element);
document.body.append(header, main, composer.element, said);
// what is pointed at lights up on the map, and what is selected there stands out in the charts
follow(document.body, () => context.scan);
log.pick(context.scan?.selected ?? "", context.scan?.scan_id);

function head() {
  const title = page === "chat" ? chat.title || t("新对话") : page === "history" ? t("全部对话") : t("设置");
  const empty = page === "chat" && !chat.messages.length;
  refill(header, JSON.stringify([page, title, empty]), () => [
    page === "chat" ? iconButton("history", t("全部对话"), () => open("history")) : iconButton("back", t("回到对话"), () => open("chat")),
    h("h1", { title }, title),
    iconButton("plus", t("新对话"), () => (fresh(), open("chat")), { disabled: empty }),
    iconButton("settings", t("设置"), () => open(page === "settings" ? "chat" : "settings"), { "aria-pressed": String(page === "settings") }),
  ]);
}

function open(what) {
  page = what;
  composer.element.hidden = what !== "chat";
  fill(main, what === "chat" ? log.element : what === "history" ? history.element : settings.element);
  if (what === "history") history.show();
  if (what === "settings") void settings.show();
  head();
  if (what === "chat") {
    log.follow();
    state();
    composer.focus();
  } else main.scrollTop = 0;
}

/** How many models the button at the input offers; the rest are in the settings. */
const OFFERED = 8;

/** What the button at the input offers: the service's models, or the settings when there is nothing to
 *  choose from yet. */
async function models() {
  const { by } = config;
  const all = SERVICES[by.service] && (listed[by.service] ?? (await list(by.service, { signal: AbortSignal.timeout(8000) }).catch(() => null)));
  const fit = all?.filter((m) => m.chat !== false) ?? [];
  if (!by.model || !fit.length) return void open("settings");
  const own = fit.find((m) => m.id === by.model) ?? { id: by.model, name: by.model };
  const some = [own, ...fit.filter((m) => m !== own)].slice(0, OFFERED);
  // (in the service's order: which one is chosen shows a tick)
  some.sort((a, b) => fit.indexOf(a) - fit.indexOf(b));
  const pick = async (id) => {
    await config.set({ models: { ...config.settings.models, [by.service]: id } });
    changed();
    composer.focus();
  };
  return [...some.map((m) => ({ name: m.name ?? m.id, note: m.remote && by.service === "ollama" ? t("云端") : m.context ? short(m.context) : null, on: m === own, run: () => m !== own && void pick(m.id) })), null, { name: t("模型和设置…"), run: () => open("settings") }];
}

/** The answer that is checked, after it is there. */
let checking = null;
/** The conversation whose answer the program is told about: the one that is open, else another. */
const busiest = () => going.get(chat.id) ?? going.values().next().value ?? checking;

/** What the lower part says: the model, how full it is, whether an answer is coming, and what the
 *  user should know before they ask. */
function state() {
  say(doing(busiest()));
  const { service, model } = config.by;
  const busy = going.has(chat.id);
  const notices = note ? [{ text: note }] : [];
  // one that goes on behind this costs money, and asks on
  for (const [id, g] of going) {
    if (id === chat.id) continue;
    notices.push({ key: id, text: t("另一个对话「{title}」还在问模型", { title: g.chat.title || t("对话") }), actions: [[t("去看"), () => void show(id).then(() => open("chat"))], [t("停下"), () => going.get(id)?.stop.abort()]] });
  }
  notice = "";
  if (!busy && model && newTo(chat, place)) {
    const key = `${chat.id} ${place.id}`;
    if (page === "chat") notice = key;
    if (notice && !shown.has(key)) drawn(key);
    notices.push({ text: t("这个对话前面的内容，连同查到的文件名和路径，也会发给 {name}。", { name: placeName(config.by, place) }), actions: [[t("开新对话"), () => (fresh(), composer.focus())]] });
  }
  if (settings.pulling) notices.push({ text: t("在下载 {name}", { name: settings.pulling }), actions: [[t("去看"), () => open("settings")]] });
  composer.state({ busy, takes: !busy || !!going.get(chat.id).hurry, model: service ? (listed[service]?.find((m) => m.id === model)?.name ?? model) : "", used: chat.live?.used() ?? chat.used, cost: costWords(chat.spent), notices });
}

/** Finds out where questions go now, for `state`. */
async function whither() {
  const by = config.by;
  // what the address says at once; whether the model is one of the cloud's, when it has answered
  place = await goesTo(by);
  if (config.key(by) !== config.key(config.by)) return;
  state();
  const facts = by.model ? await factsOf(by).catch(() => null) : null;
  const now = await goesTo(by, facts);
  if (config.key(by) !== config.key(config.by)) return;
  place = now;
  state();
}

/** A line above the input for a few seconds. */
function tell(text) {
  note = text;
  said.textContent = text;
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => ((note = ""), state()), 6000);
  state();
}

// ------------------------------------------------------------------ conversations

/** The one with this id, where it is being answered, or else from the store. */
async function show(id) {
  const c = going.get(id)?.chat ?? (id === chat.id ? chat : await chats.open(id, (done, total) => say({ text: t("在读对话"), detail: chats.list.find((x) => x.id === id)?.title ?? "", ...(total > 1 && { done, total }) })));
  say(doing(busiest()));
  if (!c) return tell(t("这个对话读不出来"));
  chat = c;
  log.show(chat, () => going.has(chat.id));
  void sk.store.set("open", id).catch(() => undefined);
  if (!going.has(id)) void settle(c);
}

function fresh() {
  chat = chats.make();
  log.show(chat, () => going.has(chat.id));
  head();
  state();
}

/** Waits for something to be stored; says so when it can't be. */
async function kept(work) {
  try {
    await work;
  } catch (e) {
    tell(e.code === "QUOTA" ? t("对话存不下了（最多 16 MB）：删掉几个旧的。这一个关掉窗口就没了。") : t("没能存下来：{why}", { why: e.message }));
  }
}

const saving = new Map(); // id → the save under way, and whether another is wanted
/** Stores a conversation, one save at a time; one that was deleted not again. */
function store(c) {
  if (deleted.has(c.id)) return Promise.resolve();
  const s = saving.get(c.id);
  if (s) return (s.more = true), s.done;
  const now = { more: false };
  now.done = (async () => {
    do {
      now.more = false;
      await kept(chats.save(c));
    } while (now.more && !deleted.has(c.id));
    saving.delete(c.id);
  })();
  saving.set(c.id, now);
  return now.done;
}

/** Stops what is under way with conversations that are about to be deleted, and waits for a save that
 *  has begun: it would write them back. */
async function finish(ids) {
  for (const id of ids) {
    deleted.add(id);
    going.get(id)?.stop.abort();
  }
  await Promise.all(ids.map((id) => saving.get(id)?.done));
}

/** Whether what is in a conversation may go to a place: not before the user could read that it does. */
const mayGo = (c, alone = false) => (to, first = true) => (alone && first) || !newTo(c, to) || Date.now() - (shown.get(`${c.id} ${to.id}`) ?? Infinity) > READ;

/** `title`: what the list calls the conversation, where the question itself says little. */
function send(text, view, title = "", quotes = null) {
  const last = going.get(chat.id);
  if (last?.hurry) {
    // (written, and only being stored: with this question it is stored again before anything is sent)
    last.next ??= () => send(text, view, title, quotes);
    return last.hurry();
  }
  if (last) return;
  const alone = !chat.messages.length;
  // a change of the view that was not made belonged to the question before
  for (const m of chat.messages) if (m.later) (m.later = false), log.changed(m);
  chat.messages.push(userMessage(text, view, quotes));
  if (!chat.named) chat.title ||= visible(titleOf(title || text));
  composer.clear();
  void sk.store.set("open", chat.id).catch(() => undefined);
  void answer(alone);
}

function edit(message, text, quotes) {
  if (going.has(chat.id)) return;
  const at = chat.messages.indexOf(message);
  if (at < 0) return;
  cutAt(at);
  // (asked anew: where they were then goes along only when they let it now; a drive they picked is no such place)
  const view = composer.without && !message.view?.drive ? null : message.view;
  chat.messages.push(userMessage(text, view, composer.without ? unplaced(quotes) : quotes));
  if (at === 0 && !chat.named) chat.title = visible(titleOf(text));
  void answer(at === 0);
}

/** Takes away the messages from `at` on, and the summary if it covers any of them. */
function cutAt(at) {
  const gone = chat.messages.splice(at);
  if (gone.some((m) => m.id === chat.summary?.upTo)) chat.summary = null;
  delete chat.used;
}

/** Answers the last question once more. */
function again() {
  if (going.has(chat.id)) return;
  const last = chat.messages.findLastIndex((m) => m.role === "user");
  if (last < 0) return;
  // looked up anew, for the model that is chosen now
  delete chat.messages[last].data;
  delete chat.messages[last].how;
  cutAt(last + 1);
  void answer();
}

/** Goes on where the last answer broke off: with what was looked up already. */
function retry() {
  const last = chat.messages.at(-1);
  if (last?.role === "assistant" && last.stop !== "rounds") chat.messages.pop();
  void answer();
}

/** `alone`: there is nothing in the conversation but the question the user just wrote. */
async function answer(alone = false) {
  const c = chat;
  const stop = new AbortController();
  const me = { chat: c, stop };
  going.set(c.id, me);
  head();
  state();
  log.order();
  log.stuck = true;
  log.follow();
  // the question is kept before it is asked: closing the panel right after must not lose it (a disk that
  // hangs doesn't hold it up for long)
  await Promise.race([store(c), new Promise((r) => setTimeout(r, 2000))]);
  let last = Date.now();
  // the numbers move also while nothing comes
  const moving = setInterval(() => {
    say(doing(busiest()));
    if (c !== chat || !c.live) return;
    log.tick();
    composer.usage(c.live.used() ?? c.used, costWords(c.spent), true);
  }, 250);
  await run(c, {
    signal: stop.signal,
    mayGo: mayGo(c, alone),
    changed: (m) => {
      if (c === chat) log.changed(m);
      // so that closing the panel loses little
      if (Date.now() - last > 3000) {
        last = Date.now();
        void store(c);
      }
    },
  });
  clearInterval(moving);
  // When it looks finished people close the panel, and what isn't stored by then is gone: so it is stored first. A disk
  // that hangs doesn't hold it up for long, a press on "stop" hardly at all, and the next question not at all.
  await new Promise((r) => {
    me.hurry = r;
    void store(c).then(r);
    setTimeout(r, stop.signal.aborted ? 500 : 3000);
    stop.signal.addEventListener("abort", r, { once: true });
    state();
  });
  going.delete(c.id);
  if (c === chat) log.tick();
  // SpaceKnife outlines the folders a plugin looks at (plugins.md, section 5.8). It still does while the answer is
  // checked, and the user can go on meanwhile: so the plugin says that it is at work until that is over, and the
  // outline with it, which stays a moment after the last look.
  const mine = { checks: true };
  const marks = (marked) => {
    if (!marked.length) return;
    if (c === chat) marked.forEach((m) => log.changed(m));
    void store(c);
  };
  const checked = doubt(c, { asks: () => ((checking = mine), say(doing(busiest()))), marks });
  state();
  void settle(c);
  void checked
    .then(marks)
    .finally(async () => {
      if (checking === mine) await new Promise((r) => setTimeout(r, 800));
      if (checking === mine) checking = null;
      say(doing(busiest()));
    });
  // (not under the user's hands, while they write a name)
  if (page === "history" && !history.element.querySelector("input")) history.show();
  if (c === chat) {
    log.dirty.add(c.messages.at(-1)?.id);
    log.order();
    head();
    said.textContent = c.messages.at(-1)?.stop === "end" ? t("回答完了") : "";
    me.next?.();
  }
}

/** Puts a summary in the place of what came before; then, if a question is open, answers it. */
async function shorten() {
  if (going.has(chat.id)) return;
  const c = chat;
  const stop = new AbortController();
  going.set(c.id, { chat: c, stop, shortens: true });
  note = t("在压缩前面的内容…");
  clearTimeout(noteTimer);
  state();
  let done = false;
  try {
    await summarise(c, { signal: stop.signal, mayGo: mayGo(c) });
    done = true;
    note = "";
  } catch (e) {
    if (stop.signal.aborted) note = "";
    else {
      const p = explain(netProblem(e), config.by);
      tell([p.title, e.detail].filter(Boolean).join(t("：")));
    }
  }
  going.delete(c.id);
  if (!done) return state();
  await store(c);
  if (c !== chat) return;
  log.show(c, () => going.has(c.id));
  const last = c.messages.at(-1);
  if (last?.role === "assistant" && last.error) retry();
  else tell(t("压缩好了，可以接着问"));
}

/** `by`: the service and model the button is about, not the one that is chosen now. */
function act(name, by, error) {
  if (name === "send_on") {
    shown.set(`${chat.id} ${error.place.id}`, 0);
    return retry();
  }
  if (name === "ask_new") {
    // the question goes along, what came before stays here
    const at = chat.messages.findLastIndex((m) => m.role === "user");
    const { text, view } = chat.messages[at];
    cutAt(at);
    void store(chat);
    fresh();
    return send(text, view);
  }
  const service = SERVICES[by.service];
  const s = { address: service?.endpoint, key: service?.secret };
  if (name === "retry") retry();
  else if (name === "go_on") void answer();
  else if (name === "summarise") void shorten();
  else if (name === "new") (fresh(), composer.focus());
  else if (name === "model" || name === "settings") open("settings");
  else if (s[name]) sk[name === "key" ? "secrets" : "endpoints"].ask(s[name]).catch(() => tell(t("在「设置 › 插件」里填")));
}

/** The user wants the change of the view after all. */
async function switchView(result, args) {
  const c = chat;
  // (it was meant for the picture that was there then)
  if (!args.scan_id && context.scan?.scan_id !== result.scan) {
    result.later = false;
    log.changed(result);
    return tell(t("眼前已经是另一次扫描了，所以没有切"));
  }
  try {
    await sk.tools.call(SHOW, spoken(args));
    delete result.later;
    if (chat === c) log.changed(result);
    void store(c);
  } catch (e) {
    tell(t("没能切过去：{why}", { why: e.message }));
  }
}

/** A call that was stopped while the program put things into the Delete basket, or still asked about it:
 *  looks whether anything went in. A click that comes later no longer counts (plugins.md, section 5.4),
 *  but one that came just before may still be at work: only when a second look finds nothing either is
 *  it said that nothing went in. Until then it says "maybe". */
async function settle(c) {
  for (const m of c.messages) {
    if (!m.staged?.unknown || m.staged.looked) continue;
    const call = c.messages.flatMap((x) => (x.role === "assistant" ? callsOf(x) : [])).find((x) => x.id === m.call);
    const paths = [call?.args?.paths].flat().filter((p) => typeof p === "string");
    let sure = true;
    const there = async () => {
      const theirs = ((await sk.tools.call("deletion_basket", {})).items ?? []).map((i) => i.path);
      const own = await asWritten(paths, theirs, call?.args?.scan_id);
      sure &&= own.sure;
      return theirs.some((x) => own.paths.some((p) => samePath(p, x) || within(p, x)));
    };
    try {
      const inside = (await there()) || (await new Promise((r) => setTimeout(r, 2000)), await there());
      if (!m.staged?.unknown) continue; // (taken out meanwhile)
      m.staged.looked = true;
      if (inside || !sure) continue; // (nothing is said to be out that may be in)
      Object.assign(m, { staged: { none: true }, text: JSON.stringify({ error: "stopped by the user; nothing was put into the Delete basket" }) });
    } catch {
      continue; // (it stays "maybe", with the button to take them out)
    }
    if (chat === c) log.changed(m);
    void store(c);
  }
}

/** Takes out of the Delete basket what a call put there; it is kept with the conversation. */
async function unstage(result, paths) {
  const c = chat;
  try {
    // the model may have written them another way than the program does: as the program has them, and as they are
    // for it to find what is the same. Its answer names all of them the way it writes them
    const own = ({ items = [] }, all) => items.filter((i) => i.mine && all.some((p) => samePath(p, i.path))).map((i) => i.path);
    const there = own(await sk.tools.call("deletion_basket", {}), paths);
    const rest = paths.filter((p) => !there.some((x) => samePath(p, x)));
    const said = there.length || rest.length ? await sk.tools.call("unstage_own", { paths: [...there, ...rest] }) : {};
    const out = said.taken_out ?? [];
    const all = [...paths, ...out, ...(said.not_yours ?? []), ...(said.not_there ?? [])];
    // (looked at again, not taken from the answer: what is still in there may be deleted later)
    const now = await sk.tools.call("deletion_basket", {});
    const left = own(now, all);
    // put in later with a folder around them: gone from the list, but not from what will be deleted
    const over = (now.items ?? []).map((i) => i.path).filter((x) => all.some((p) => within(p, x)));
    const before = result.staged?.out ?? [];
    result.staged = { added: 0, before: 0, refused: [], refusedCount: 0, missing: [], inside: null, ...result.staged, out: [...before, ...out], left, over };
    delete result.staged.unknown;
    if (chat === c) log.changed(result);
    void store(c);
  } catch (e) {
    tell(t("没能取出来：{why}", { why: e.message }));
  }
}

async function reveal(path, scan) {
  const scan_id = scan ?? context.scan?.scan_id;
  if (!scan_id) return tell(t("没有打开的扫描，没法定位"));
  try {
    await sk.view.reveal({ scan_id, path });
  } catch (e) {
    if (e.code !== "BUSY") tell(e.code === "PERMISSION_DENIED" ? t("「读扫描结果」这项权限关着，没法定位") : t("这次扫描里找不到它：可能删了、改了名，或者那次扫描已经关掉"));
  }
}

async function save(id, kind) {
  const c = going.get(id)?.chat ?? (id === chat.id ? chat : await chats.open(id));
  if (!c) return;
  const name = (c.title || t("对话")).slice(0, 60);
  try {
    if (await sk.files.save(kind === "json" ? { name: `${name}.json`, text: asJson(c) } : { name: `${name}.txt`, text: asText(c, { results: kind === "full" }) })) await sk.toast(t("存好了"));
  } catch (e) {
    if (e.code !== "BUSY") tell(e.code === "PERMISSION_DENIED" ? t("「保存文件」这项权限关着") : t("没能存下来：{why}", { why: e.message }));
  }
}

// ------------------------------------------------------------------ an empty conversation

/** The last part of a path. */

/** What is asked. No names in these: a file's name in them would be the user's own words to the model,
 *  whatever it says. The path goes along marked as data (messages.js, `view`). */
const QUESTIONS = {
  what: (v) => (v?.selected ? t("选中的这一项是什么？能不能删，删了会怎样？") : null),
  overview: () => t("给我一份概览：空间都用在哪些事情上，哪些放了很久，能腾出多少。"),
  cleanup: () => t("有哪些可以清理的？按能腾出多少空间排一下，说明各是什么、怎么清理。"),
  old: () => t("找出一年多没有改过的大文件。"),
};

/** What the list calls a conversation that began with one of them. */
const titleFor = (id, v) => (id === "what" ? t("「{name}」是什么", { name: nameOf(v.selected) }) : "");

function suggest() {
  const { service, model } = config.by;
  if (!service || !model) {
    return h(
      "div",
      { class: "empty" },
      h("h2", null, t("问问你的磁盘")),
      h("p", null, t("AI 助手看你打开的扫描，回答空间用在哪、那是什么、怎么清理。它用你自己的模型：自己电脑上的 Ollama，或者 Claude、Gemini 这样的在线服务。")),
      h("p", { class: "muted" }, t("问题和查到的文件名、路径、大小会发给你选的服务。不想让它们出这台电脑，就用 Ollama 里在本机跑的模型。文件的内容从不发送。")),
      h("p", { class: "muted" }, t("它给信息和建议，删不删由你决定；它自己删不了任何东西。")),
      h("button", { type: "button", class: "primary", onclick: () => open("settings") }, t("选模型服务")),
    );
  }
  const view = composer.place;
  const ask = (id) => {
    const text = QUESTIONS[id](view);
    if (id === "overview") return h("button", { type: "button", class: "suggestion first", onclick: () => send(text, view, t("概览")) }, icon("chart"), h("span", null, h("span", { class: "strong" }, t("给我一份概览")), h("span", { class: "muted small" }, t("按用途分组、放了多久、能腾出多少，画成几张图"))));
    return text && h("button", { type: "button", class: "suggestion", onclick: () => send(text, view, titleFor(id, view)) }, text, id === "what" && h("bdi", { class: "muted small mono" }, visible(nameOf(view.selected))));
  };
  return h("div", { class: "empty" }, h("h2", null, t("问问你的磁盘")), context.scan ? h("div", { class: "suggestions" }, ["overview", "what", "cleanup", "old"].map(ask)) : drives());
}

/** Nothing is open: the drives to scan, one click each. Where a drive is goes along as data, not in the
 *  user's words: on macOS and Linux it holds the volume's name, and whoever made the disk chose that. */
function drives() {
  const box = h("div", { class: "suggestions" }, h("p", { class: "muted" }, t("先在 SpaceKnife 里打开一次扫描，或者让它扫描一个文件夹。")));
  // a model that can't call tools can't scan either
  if (config.of(config.by).tools === false) return box;
  void sk.tools.call("list_drives", {}).then(
    ({ drives: all }) => {
      const real = all.filter((d) => d.total > 0).slice(0, 6);
      if (!real.length) return;
      fill(
        box,
        h("p", { class: "muted" }, t("还没有打开的扫描。扫一个盘，再问它：")),
        real.map((d) =>
          h(
            "button",
            { type: "button", class: "suggestion drive", onclick: () => send(t("扫描我选的这个盘，看看空间都用在哪。"), { drive: d.path }, t("扫描 {path}", { path: d.path })) },
            icon("drive"),
            h("span", null, `${t("扫描 {path}", { path: visible(d.path) })}${d.label ? `  ${visible(d.label)}` : ""}`),
            h("span", { class: "muted small" }, `${size(d.used)} / ${size(d.total)}`),
            h("span", { class: "bar" }, h("span", { style: `width:${Math.round((100 * d.used) / d.total)}%` })),
          ),
        ),
      );
    },
    () => undefined, // not allowed to: the line stays
  );
  return box;
}

// ------------------------------------------------------------------ what the program says

async function command({ id }) {
  if (id === "ask") return open("chat");
  const text = QUESTIONS[id]?.(context.scan);
  if (!text) return open("chat");
  // a question of its own: not in the middle of another conversation
  if (chat.messages.length) fresh();
  open("chat");
  // nothing to ask yet: the question stays in the box
  if (!config.by.model) return void (composer.box.value = text), composer.grow();
  // where the user is goes along only when they let it; the one item they chose the command on does
  const { scan_id, selected } = context.scan ?? {};
  send(text, composer.place ?? (id === "what" ? { scan_id, selected } : null), titleFor(id, context.scan));
}

/** Another language: every text is made anew, once nothing is being answered. */
const speak = () => (going.size || settings.pulling ? setTimeout(speak, 1000) : location.reload());

/** Whether the scans that something in the question was quoted from are still open. */
async function stillOpen() {
  if (!composer.quotes.items.length) return;
  const said = await sk.tools.call("list_scans", {}).catch(() => null);
  if (Array.isArray(said?.scans)) composer.still(new Set(said.scans.map((x) => x.scan_id)));
}
sk.on("context", (c) => {
  const other = c.language !== context.language;
  context = c;
  composer.where(c.scan);
  void stillOpen();
  log.pick(c.scan?.selected ?? "", c.scan?.scan_id);
  if (other) speak();
  if (log.chat && !chat.messages.length) log.order();
});
sk.on("settings", () => {
  // the address, a key or a permission may have changed
  forget();
  void whither();
  if (page === "settings") void settings.show();
});
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || e.defaultPrevented) return;
  if (going.has(chat.id) && page === "chat") {
    e.preventDefault();
    going.get(chat.id).stop.abort();
  } else if (page !== "chat") {
    e.preventDefault();
    open("chat");
  }
});

const before = await sk.store.get("open").catch(() => null);
// (one that can't be read must not keep the others from being opened)
const opened = !!before && chats.list.some((c) => c.id === before) && (await show(before).then(() => true, (e) => void tell(t("上次的对话读不出来：{why}", { why: e.message }))));
if (!opened) {
  if (chat.messages.length) chat = chats.make();
  composer.where(context.scan); // what an empty conversation offers is about it
  log.show(chat, () => going.has(chat.id));
}
composer.where(context.scan);
open("chat");
say(doing(busiest()));
ready();
window.early.stop();
// (in the program's own bar)
sk.on("stop", () => busiest()?.stop?.abort()); // (while an answer is only checked, there is nothing to stop)
sk.on("command", (c) => void command(c));
/** The user sent items of the map over here, to ask about them. */
sk.on("quote", (q) => {
  open("chat");
  composer.quote(q);
  composer.focus();
});
for (const c of window.early.splice(0)) await command(c);
// what a program closed in the middle of deleting left behind
void chats.sweep().catch(() => undefined);
// the numbers under the input, for a conversation that has none yet
await whither();
if (config.by.model && !chat.used) void factsOf(config.by).then((f) => (chat.used ??= { tokens: 0, limit: limitOf(config.by, f).limit, exact: true }, state()), () => undefined);
