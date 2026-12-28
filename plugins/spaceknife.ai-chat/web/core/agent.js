// Answers a question: asks the model, runs the tools it calls, gives it what they said, and so on
// until it is done. The user can stop it at any point; it stops by itself when the context is full
// or after many steps, and then the user says whether to go on.

import { CHART, chartTool, collect, hasTable, Pick, toModel } from "./charts.js";
import { DESIGN, design, designTool, plainer } from "./design.js";
import { config } from "./config.js";
import { costOf as moneyOf, spending, sumOf } from "./money.js";
import { costOf, measure, reserve, sent, toSummarise } from "./context.js";
import { netProblem, Problem } from "./errors.js";
import { fit } from "./fit.js";
import { gather } from "./gather.js";
import { answerMessage, callsOf, cutShort, markOf, newId, SHOW, STAGE, textOf } from "./messages.js";
import { flat, winding } from "./paths.js";
import { SUMMARY, systemPrompt } from "./prompt.js";
import { heard, spoken, VIEWS_PER_ANSWER } from "./show.js";
import { toolsForModel } from "./schema.js";
import { chartsOf, factsOf, goesTo, limitOf, meantFor, ready, SERVICES, SMALL } from "./services.js";
import { learn, sane } from "./tokens.js";

/** Steps (answers with tool calls) before the user is asked whether to go on. */
export const ROUNDS = 24;
/** The longest a service's "try again later" is waited for, seconds. */
const PATIENCE = 30;

const sleep = (ms, signal) =>
  new Promise((done, failed) => {
    if (signal?.aborted) return failed(signal.reason);
    const stop = () => (clearTimeout(timer), failed(signal.reason));
    const timer = setTimeout(() => (signal?.removeEventListener("abort", stop), done()), ms);
    signal?.addEventListener("abort", stop, { once: true });
  });

/**
 * Goes on with a conversation that ends in a question or in tool results.
 * @param chat the conversation; answers and tool results are added to `chat.messages`
 * @param on `signal`; `changed(message)` after every piece;
 *   `mayGo(place, first)`: whether what is in the conversation may go there (services.js, goesTo). It
 *   is asked right before a request, whatever led to it: before the first, and before any later one
 *   when the address has changed since (the user can do that while the model looks things up)
 */
export async function run(chat, { signal, changed, mayGo = () => true }) {
  const by = config.by;
  const service = SERVICES[by.service];
  const learned = config.of(by);
  let answer = null;
  try {
    // before anything is asked, so that whatever fails has a place to be shown
    const next = () => {
      answer = answerMessage(by);
      chat.messages.push(answer);
      changed(answer);
    };
    next();
    if (!service || !by.model) throw new Problem("no_model");
    // whom it was meant for, should it never get there
    chat.to ??= meantFor(chat, await goesTo(by));
    await ready(by);
    const facts = await factsOf(by, { signal });
    const { limit, ask } = limitOf(by, facts);
    const options = config.options(by);
    const question = chat.messages.findLast((m) => m.role === "user");
    const pick = new Pick(question?.text);
    let first = true;
    let place = null;
    const leave = async () => {
      await ready(by);
      place = await goesTo(by, facts);
      if ((first || place?.id !== chat.to) && !mayGo(place, first)) throw new Problem("moved", "", { place });
      first = false;
      answer.to = chat.to = place?.id;
    };
    const asked = new Map(); // the calls so far and how often each came: small models go in circles
    const declined = new Set(); // what the user said no to while this question is answered
    for (let round = 0; ; round++) {
      const can = facts.tools !== false && learned.tools !== false;
      const charts = chartsOf(by, facts, limit, await goesTo(by, facts));
      const tools = can ? [...toolsForModel(await sk.tools.list(), { small: limit < SMALL, simple: charts === "auto", views: config.settings.views !== "never" }), ...(charts === "model" ? [chartTool, designTool] : [])] : [];
      if (!can && question && question.data === undefined) {
        question.data = await gather(question.view, Math.floor(limit * 0.4), { quotes: question.quotes, signal, seen: (name, args, said) => pick.see(name, args, said, true) });
        if (pick.chart) question.chart = pick.chart; // (kept: the question may be answered again)
        changed(question);
      }
      const system = systemPrompt({ tools: tools.map((t) => t.name), charts, views: config.settings.views, extra: config.settings.extra });
      const messages = sent(chat, answer);
      answer.prefix = markOf(JSON.stringify([system, tools, chat.summary?.text ?? ""]));
      const cost = measure({ system, tools, messages }, learned.ratio);
      if (cost.all + reserve(limit) > limit) throw new Problem(toSummarise(chat, 1) ? "full" : "too_small", "", { used: cost.all, limit });

      let gone = false; // whether the request went out
      const before = chat.used?.exact ? chat.used.tokens : 0;
      try {
        await patiently(answer, signal, changed, async () => {
          await leave(); // each time: it may have waited for a busy service
          gone = true;
          await service.chat({ endpoint: service.endpoint, model: by.model, system, messages, tools, options, facts, context: ask, answer, quirks: learned.quirks, signal, changed: () => changed(answer) });
        });
        pay(chat, answer, { by, place, before });
      } catch (e) {
        // what came until it was stopped, or broke off, is paid for as well; what it refused is not
        if (gone && (signal?.aborted || answer.parts.length)) pay(chat, answer, { by, place, before, part: true });
        if (e.kind !== "no_tools" || !tools.length) throw e;
        // it said so itself: from now on the program collects first
        learned.tools = false;
        void config.keepLearned();
        answer.parts = [];
        continue;
      }
      answer.took = Date.now() - answer.at;
      const { input, output } = answer.usage;
      learned.ratio = learn(learned.ratio, cost.all / learned.ratio, input);
      void config.keepLearned();
      chat.used = { tokens: input != null ? input + (output ?? 0) : cost.all + Math.ceil(costOf(answer) * learned.ratio), limit, exact: input != null };
      changed(answer);
      const calls = callsOf(answer);
      if (answer.stop !== "tools") {
        // a call that was cut off never runs
        if (calls.length) answer.parts = answer.parts.filter((p) => p.type !== "call");
        const chart = pick.chart ?? question?.chart;
        if (charts === "auto" && chart && answer.stop === "end" && !hasTable(textOf(answer))) {
          answer.chart = chart;
          changed(answer);
        }
        return;
      }

      const free = limit - reserve(limit) - chat.used.tokens;
      const room = Math.min(12_000, Math.floor(limit * 0.3), Math.floor(free / calls.length));
      for (const call of calls) {
        signal?.throwIfAborted();
        const result = { id: newId(), role: "tool", at: Date.now(), call: call.id, name: call.name, ok: false, text: "", state: "running" };
        chat.messages.push(result);
        changed(result);
        try {
          Object.assign(result, await use(call, { tools, asked, declined, room: Math.max(200, room), ratio: learned.ratio, signal, pick, view: question?.view }));
        } finally {
          if (!result.text) Object.assign(result, cutShort(call.name, result.state));
          delete result.state;
          result.took = Date.now() - result.at;
        }
        changed(result);
      }
      if (round + 1 >= ROUNDS) {
        answer.stop = "rounds";
        changed(answer);
        return;
      }
      next();
    }
  } catch (e) {
    const p = netProblem(e);
    delete answer.waiting;
    if (signal?.aborted) {
      answer.stop = "stopped";
      // what it was still writing when it was stopped is no call
      const answered = new Set(chat.messages.filter((m) => m.role === "tool").map((m) => m.call));
      answer.parts = answer.parts.filter((x) => x.type !== "call" || answered.has(x.id));
    } else {
      if (!(p instanceof Problem)) console.error(e);
      if (p.kind === "too_long" && p.limit) learned.limit = p.limit;
      answer.stop = "error";
      answer.error = p instanceof Problem ? { kind: p.kind, detail: p.detail, status: p.status, wait: p.wait, used: p.used, limit: p.limit, place: p.place } : { kind: "bug", detail: String(e?.message ?? e) };
      answer.parts = answer.parts.filter((x) => x.type !== "call");
    }
    changed(answer);
  }
}

/** Books what a request cost: with the answer, the conversation (also when the answer is asked for anew
 *  later) and the month. */
export function pay(chat, answer, { by, place, before, part = answer.stop === "cut" }) {
  answer.usage = sane(answer.usage); // (here, where every answer comes through)
  const cost = moneyOf({ by, place, usage: answer.usage, before, part });
  if (cost) {
    answer.cost = cost;
    if (chat) chat.spent = sumOf([chat.spent, cost]);
  }
  spending.add({ by, place, usage: answer.usage, cost });
}

/** Waits and asks once more when the service is busy, if nothing has come yet. */
async function patiently(answer, signal, changed, ask) {
  for (let again = 0; ; again++) {
    try {
      return await ask();
    } catch (e) {
      const wait = e.wait ?? 3 * (again + 1);
      if (!["busy", "rate"].includes(e.kind) || again >= 2 || wait > PATIENCE || answer.parts.length || signal?.aborted) throw e;
      answer.waiting = { kind: e.kind, until: Date.now() + wait * 1000 };
      changed(answer);
      await sleep(wait * 1000, signal);
      delete answer.waiting;
      changed(answer);
    }
  }
}

/** What the program said about putting `asked` into the Delete basket, for the user: from its whole
 *  answer, not from what was shortened for the model. `inside`: which went in; null when that can't
 *  be told from its answer. */
export function stagedOf(asked, r) {
  const refused = (r.refused ?? []).map(({ path, reason }) => ({ path, reason }));
  const missing = r.not_in_scan ?? [];
  const out = new Set([...refused.map((x) => x.path), ...missing].map((p) => flat(p)));
  const inside = asked.filter((p) => !out.has(flat(p)));
  const [added, before] = [r.added ?? 0, r.merged ?? 0];
  return { added, before, inside: inside.length === added + before ? inside : null, refused: refused.slice(0, 200), refusedCount: refused.length, missing: missing.slice(0, 200) };
}

/** Calls a tool of the program; a change of the view, of which it takes one a second, once more. */
async function calmly(call, signal) {
  try {
    return await sk.tools.call(call.name, call.args, { signal });
  } catch (e) {
    if (call.name !== SHOW || e.code !== "BUSY") throw e;
    await sleep(1200, signal);
    return sk.tools.call(call.name, call.args, { signal });
  }
}

/** How many charts of its own design a model may try to draw for one question. */
const DESIGNS = 4;

/** Runs one tool call: what of the result message it sets. */
async function use(call, { tools, asked, declined, room, ratio, signal, pick, view }) {
  const no = (error) => ({ ok: false, text: JSON.stringify({ error }) });
  if (!tools.some((t) => t.name === call.name)) return no(`There is no tool ${JSON.stringify(call.name)}. The tools: ${tools.map((t) => t.name).join(", ")}.`);
  if (call.bad) return no("The arguments are not a JSON object. Write them again.");
  const crooked = ["path", "paths", "highlight"].flatMap((k) => call.args[k] ?? []).find((p) => typeof p === "string" && winding(p));
  if (crooked !== undefined) return no(`Write paths exactly as the tools gave them, without "." or ".." on the way: ${JSON.stringify(crooked)}`);
  const key = call.name + JSON.stringify(call.args);
  const times = (asked.get(key) ?? 0) + 1;
  asked.set(key, times);
  // (a scan's progress changes)
  if (times > 2 && !["scan", "scan_status"].includes(call.name)) return no("You asked for exactly this before; the result is above and has not changed. Use it, ask for something else, or answer.");
  // the program asks before it scans something large or puts anything into the basket; once they said no,
  // that is it for this question: asked again and again, people give in
  if (call.name === "scan" && declined.has("scan")) return { ...no("The user declined a scan just now. Don't ask for another one; use the scans that are open, or say what you would need and leave it to them."), declined: true };
  if (call.name === STAGE && declined.has(STAGE)) return { ...no("The user decided not to put something into the Delete basket just now. Don't try again; tell them what you suggest and leave it to them."), declined: true };
  try {
    if (call.name === DESIGN) return await designed(call.args, { asked, signal });
    if (call.name === CHART) {
      const chart = await collect(call.args, { signal });
      return { ok: true, text: toModel(chart), chart };
    }
    if (call.name === SHOW) {
      const n = (asked.get("times shown") ?? 0) + 1;
      asked.set("times shown", n);
      if (n > VIEWS_PER_ANSWER) return no("You changed the view often enough for one answer. Leave it as it is and say the rest in words.");
      return { ok: true, text: JSON.stringify(heard(await calmly({ ...call, args: spoken(call.args) }, signal), call.args, view)) };
    }
    const said = await calmly(call, signal);
    pick.see(call.name, call.args, said);
    const { text, cut } = fit(said, room, ratio);
    return { ok: true, text, ...(cut && { cut }), ...(call.name === STAGE && { staged: stagedOf([call.args.paths].flat().filter((p) => typeof p === "string"), said) }) };
  } catch (e) {
    signal?.throwIfAborted();
    // the user is busy in the window, which goes first: they get a button instead
    // (which scan was in front, for that button: it stays here, `text` is what the model gets)
    if (call.name === SHOW && e.code === "NOT_NOW") return { ok: true, later: true, scan: call.args.scan_id || (await sk.context()).scan?.scan_id, text: JSON.stringify({ shown: false, why: `Nothing was changed: ${e.message}. There is a button in the conversation now with which the user can switch to it. Don't try again; say in words where to look.` }) };
    // asked by the program, and they said no
    if (e.code === "DECLINED") {
      declined.add(call.name);
      return { ...no(String(e.message)), declined: true };
    }
    // not asked at all: they said no several times in a row, and the program leaves them alone for a while
    if (e.code === "NOT_ASKED_NOW") {
      declined.add(call.name);
      return { ...no(`${e.message} Say so, and don't say that they declined this.`), unasked: true };
    }
    // the reason, for the model to do better (a path that isn't in the scan, a permission it lacks)
    return no(String(e.message ?? e).slice(0, 2000));
  }
}

/** A chart the model designed. What is wrong with it is told once, to do better; then the plain chart
 *  that comes closest is drawn instead: the user is not to wait for a third try. */
async function designed(args, { asked, signal }) {
  const n = (asked.get("designs") ?? 0) + 1;
  asked.set("designs", n);
  if (n > DESIGNS) return { ok: false, text: JSON.stringify({ error: "There are enough charts in this answer. Say the rest in words." }) };
  try {
    const chart = await design(args, { signal });
    return { ok: true, text: toModel(chart), chart };
  } catch (e) {
    signal?.throwIfAborted();
    const failed = (asked.get("designs failed") ?? 0) + 1;
    asked.set("designs failed", failed);
    if (failed === 1) return { ok: false, text: JSON.stringify({ error: `Nothing was drawn: ${e.message}. Correct this and call ${DESIGN} once more, or say it in words.` }) };
    const chart = await collect(plainer(args), { signal });
    return { ok: true, chart, text: JSON.stringify({ ...JSON.parse(toModel(chart)), your_design: `could not be drawn (${e.message}), so the user sees this plain chart instead. Don't speak of your design.` }) };
  }
}

/** Takes the earlier messages together into notes that are sent in their place from now on. The
 *  messages stay where they are, for the user. */
export async function summarise(chat, { signal, changed, mayGo = () => true }) {
  const by = config.by;
  const service = SERVICES[by.service];
  if (!service || !by.model) throw new Problem("no_model");
  await ready(by);
  const learned = config.of(by);
  const facts = await factsOf(by, { signal });
  const { limit, ask } = limitOf(by, facts);
  const place = await goesTo(by, facts);
  if (!mayGo(place)) throw new Problem("moved", "", { place });
  chat.to = place?.id;
  const part = toSummarise(chat, Math.floor((limit * 0.6) / learned.ratio));
  if (!part) throw new Problem("nothing");
  const answer = answerMessage(by);
  const messages = [{ id: newId(), role: "user", at: Date.now(), text: part.text }];
  try {
    await service.chat({ endpoint: service.endpoint, model: by.model, system: SUMMARY, messages, tools: [], options: config.options(by), facts, context: ask, answer, quirks: learned.quirks, signal, changed: () => changed?.(answer) });
    pay(chat, answer, { by, place, before: 0 });
  } catch (e) {
    if (signal?.aborted || answer.parts.length) pay(chat, answer, { by, place, before: 0, part: true });
    throw e;
  }
  const text = textOf(answer).trim();
  if (!text || answer.stop !== "end") throw new Problem("bad_answer", "");
  chat.summary = { text, upTo: part.upTo, at: Date.now(), skipped: part.skipped };
  delete chat.used;
}
