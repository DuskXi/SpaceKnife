// Answers a question: asks the model, runs the tools it calls, gives it what they said, and so on
// until it is done. The user can stop it at any point; it stops by itself when the context is full
// or after many steps, and then the user says whether to go on.

import { CHART, chartTool, collect, hasTable, Pick, toModel } from "./charts.js";
import { numbersOnly, DESIGN, design, designOnly, designTool, plainer, tells } from "./design.js";
import { config } from "./config.js";
import { costOf as moneyOf, spending, sumOf } from "./money.js";
import { measure, reserve, sent, squeeze, toSummarise } from "./context.js";
import { netProblem, Problem } from "./errors.js";
import { fit } from "./fit.js";
import { gather } from "./gather.js";
import { answerMessage, callsOf, cutShort, markOf, moreMessage, newId, parseArgs, SHOW, STAGE, textOf } from "./messages.js";
import { CALC, calcTool, calculate, earlier } from "./calc.js";
import { derived, summed } from "./derive.js";
import { instead, isGone } from "./gone.js";
import { asWritten } from "./home.js";
import { Live, madeOf } from "./live.js";
import { isLost, lookFor, OWN } from "./lost.js";
import { exact, mend, notesOf, READS } from "./mend.js";
import { strictSchema } from "./reading.js";
import { inWords, lookedAt, placeKey, standsOut } from "./traits.js";
import { askMore, howTo, inOtherLetters, isOpen, lacking, more, remind } from "./open.js";
import { flat, winding } from "./paths.js";
import { SUMMARY, systemPrompt } from "./prompt.js";
import { heard, spoken, VIEWS_PER_ANSWER } from "./show.js";
import { toolsForModel } from "./schema.js";
import { chartsOf, factsOf, goesTo, limitOf, meantFor, ready, SERVICES, SMALL } from "./services.js";
import { learn, sane } from "./tokens.js";

/** Steps (answers with tool calls) before the user is asked whether to go on. */
export const ROUNDS = 24;
/** With less context than this a model that draws gets the short list of tools: their explanations alone
 *  would take half of it. */
const ROOMY = 30_000;
/** The longest a service's "try again later" is waited for, seconds. */
const PATIENCE = 30;
/** The longest an answer that is there waits for what is only nice to know beside it, milliseconds. */
const SOON = 2000;

const sleep = (ms, signal) =>
  new Promise((done, failed) => {
    if (signal?.aborted) return failed(signal.reason);
    const stop = () => (clearTimeout(timer), failed(signal.reason));
    const timer = setTimeout(() => (signal?.removeEventListener("abort", stop), done()), ms);
    signal?.addEventListener("abort", stop, { once: true });
  });
/** What `ask(signal)` says within SOON, else nothing; what it still waits for then is called off.
 *  (The web view of the first macOS 14 can't join two signals into one.) */
const soon = (ask, signal) => {
  const stop = new AbortController();
  return Promise.race([ask(stop.signal), sleep(SOON, signal)]).catch(() => null).finally(() => stop.abort());
};

/**
 * Goes on with a conversation that ends in a question or in tool results.
 * @param chat the conversation; answers and tool results are added to `chat.messages`
 * @param on `signal`; `changed(message)` after every piece;
 *   `mayGo(place, first)`: whether what is in the conversation may go there (services.js, goesTo). It
 *   is asked right before a request, whatever led to it: before the first, and before any later one
 *   when the address has changed since (the user can do that while the model looks things up)
 */
export async function run(chat, on) {
  chat.live = new Live();
  try {
    await answering(chat, on);
  } finally {
    chat.used = chat.live.used() ?? chat.used;
    delete chat.live;
  }
}

async function answering(chat, { signal, changed, mayGo = () => true }) {
  const { live } = chat;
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
    const declined = new Map(); // what the user said no to while this question is answered, or was not asked about
    for (let round = 0; ; round++) {
      const can = facts.tools !== false && learned.tools !== false;
      const charts = chartsOf(by, facts, limit, await goesTo(by, facts));
      const all = can ? await sk.tools.list() : [];
      // what each takes, also what this model isn't told of
      const takes = Object.fromEntries(toolsForModel(all).map((t) => [t.name, t.input_schema]));
      const tools = can ? [...toolsForModel(all, { small: limit < SMALL || (charts === "eager" && limit < ROOMY), scans: charts === "eager", simple: charts === "auto", views: config.settings.views !== "never" }), calcTool, ...(["eager", "model"].includes(charts) ? [chartTool, designTool] : [])] : [];
      // (without a look at the drives it can't show how full one is)
      const at = tools.indexOf(designTool);
      if (at >= 0 && !tools.some((t) => t.name === "list_drives")) tools[at] = designOnly;
      if (!can && question && question.data === undefined) {
        question.data = await gather(question.view, Math.floor(limit * 0.4), { quotes: question.quotes, signal, seen: (name, args, said) => pick.see(name, args, said, true) });
        if (pick.chart) question.chart = pick.chart; // (kept: the question may be answered again)
        changed(question);
      }
      // an open question calls for charts: the plugin sees to it (open.js)
      if (question && question.how === undefined && charts === "eager") {
        question.how = isOpen(question) ? howTo(question.text) : "";
        changed(question);
      }
      const wanted = () => charts === "eager" && lacking(chat, question);
      // one call once more, written by its schema: for a model that makes the same mistake again
      const rewrite = async (name, schema, meant, error) => {
        if (learned.quirks.no_format || (by.service === "ollama" && facts.remote)) return null; // (Ollama's cloud can't)
        const extra = answerMessage(by);
        const own = answer;
        const ask1 = JSON.stringify({ meant, what_was_wrong: error });
        let gone = false;
        let paid = false;
        const settle = (part) => {
          paid = true;
          pay(chat, extra, { by, place, before: 0, part });
          if (extra.cost) own.cost = sumOf([own.cost, extra.cost]);
          own.rewrote = (own.rewrote ?? 0) + 1;
          changed(own);
        };
        try {
          await leave();
          gone = true;
          await service.chat({ endpoint: service.endpoint, model: by.model, system: REWRITE, messages: [{ id: newId(), role: "user", at: Date.now(), text: ask1 }], tools: [], options, facts, context: ask, answer: extra, quirks: learned.quirks, signal, changed: () => undefined, format: { name, schema } });
          settle();
          const { args, bad } = parseArgs(textOf(extra));
          return bad ? null : args;
        } catch (e) {
          if (gone && !paid && (signal?.aborted || extra.parts.length)) settle(true);
          signal?.throwIfAborted();
          // (only when the refusal is about the format: anything else may be over the next time)
          if ([400, 404, 422, 501].includes(e?.status) && /format|schema|json|structured/i.test(e.detail ?? "")) {
            learned.quirks.no_format = true;
            void config.keepLearned();
          }
          return null;
        }
      };
      const system = systemPrompt({ tools: tools.map((t) => t.name), charts, views: config.settings.views, extra: config.settings.extra });
      let messages = sent(chat, answer);
      answer.prefix = markOf(JSON.stringify([system, tools, chat.summary?.text ?? ""]));
      let cost = measure({ system, tools, messages }, learned.ratio);
      const over = cost.all + reserve(limit) - limit;
      const less = over > 0 ? squeeze(messages, over / learned.ratio) : null;
      if (less) {
        messages = less.messages;
        answer.left = less.left;
        cost = measure({ system, tools, messages }, learned.ratio);
      } else if (over > 0) throw new Problem(toSummarise(chat, 1) ? "full" : "too_small", "", { used: cost.all, limit });

      live.asks(madeOf({ system, tools, messages, summary: chat.summary?.text }, learned.ratio), { limit, reserve: reserve(limit), ratio: learned.ratio });
      changed(answer);
      let gone = false; // whether the request went out
      let came = 0; // when the first piece of it did
      const sent_ = performance.now();
      const before = chat.used?.exact ? chat.used.tokens : 0;
      try {
        await patiently(answer, signal, changed, async () => {
          await leave(); // each time: it may have waited for a busy service
          if (service.cold && !facts.remote) {
            // (only to say so: loading a large model takes minutes, and nothing comes meanwhile. Asked before the question
            // goes out: once that is there, the model counts as loaded)
            const told = service.cold(by.model, ask, { signal }).then((yes) => {
              if (!yes || answer.stop || answer.parts.length) return;
              answer.loading = true;
              changed(answer);
            }, () => undefined);
            await Promise.race([told, new Promise((r) => setTimeout(r, 300))]);
            signal?.throwIfAborted();
            await leave(); // (the address may be another one by now)
          }
          gone = true;
          await service.chat({ endpoint: service.endpoint, model: by.model, system, messages, tools, options, facts, context: ask, answer, quirks: learned.quirks, signal, changed: () => ((came ||= performance.now()), live.piece(answer), changed(answer)) });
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
      delete answer.loading;
      delete answer.typed;
      // (a service that doesn't time it: up to the first piece it read, from then on it wrote)
      if (came && answer.usage) (answer.usage.readMs ??= came - sent_), (answer.usage.writeMs ??= performance.now() - came);
      answer.took = Date.now() - answer.at;
      const { input, output } = answer.usage;
      learned.ratio = learn(learned.ratio, cost.all / learned.ratio, input);
      void config.keepLearned();
      live.stepped({ input, output });
      chat.used = live.used();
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
        if (service.onGpu && !facts.remote) {
          const [part, mine] = [await soon((signal) => service.onGpu(by.model, { signal }), signal), answer];
          if (part != null && part < 0.99) (mine.partly = part), changed(mine);
        }
        if (charts !== "eager" || answer.stop !== "end" || round + 1 >= ROUNDS || !askMore(chat, question)) return;
        const asks = moreMessage(more(question.text));
        chat.messages.push(asks);
        changed(asks);
        asked.delete("design mistake");
        next();
        continue;
      }

      const free = limit - reserve(limit) - chat.used.tokens;
      const room = Math.min(12_000, Math.floor(limit * 0.3), Math.floor(free / calls.length));
      for (const call of calls) {
        signal?.throwIfAborted();
        const result = { id: newId(), role: "tool", at: Date.now(), call: call.id, name: call.name, ok: false, text: "", state: "running" };
        const as = toolOf(call.name, tools)?.name;
        if (as && as !== call.name) result.as = as; // (what it is shown as; the service gets the name it gave)
        chat.messages.push(result);
        live.looks();
        changed(result);
        try {
          Object.assign(result, await use(call, { tools, takes, asked, declined, room: Math.max(200, Math.min(1500, limit * 0.08), room), ratio: learned.ratio, signal, pick, view: question?.view, wanted, question: question?.text ?? "", open: !!question?.how, rewrite, chat }));
        } finally {
          if (!result.text) Object.assign(result, cutShort(call.name, result.state));
          // no name in it can pass for a tag of the plugin's own (in JSON it says the same)
          result.text = result.text.replaceAll("<", "\\u003c");
          delete result.state;
          result.took = Date.now() - result.at;
          live.looked(as ?? call.name, result.text);
        }
        changed(result);
        if (result.chart) for (const m of chat.messages) if (m.chart?.missed !== undefined && m !== result) changed(m);
      }
      const total = asked.get("total");
      if (total && (total.left < 0 || total.refused)) answer.spent = true;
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
    delete answer.loading;
    delete answer.typed;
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

/** The same for the call as the model made it, whichever way it wrote the paths. */
async function putIn({ paths, scan_id }, said) {
  const theirs = [...(said.basket?.items ?? []), ...(said.refused ?? [])].map((x) => x.path).concat(said.not_in_scan ?? []);
  return stagedOf((await asWritten([paths].flat().filter((p) => typeof p === "string"), theirs, scan_id)).paths, said);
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

/** For how many folders in one answer SpaceKnife says what stands out in them, and from what part of the first
 *  one on. */
const LOOKED = 6;
const PART = 0.05;
const REWRITE = "Write the arguments of one call as JSON that fits the schema. Keep what was meant. Leave out what the schema has no place for.";

/** An answer of a tool with more fields in front. */
const withMore = (text, more) => (Object.keys(more).length && text.startsWith("{") ? JSON.stringify({ ...more, ...JSON.parse(text) }) : text);

const plain = (name) => name.toLowerCase().replace(/^functions?[._]/, "").replace(/[\s-]+/g, "_");
/** The tool that is meant. One that changes something has to be called by its very name. */
const toolOf = (name, tools) => tools.find((t) => t.name === name) ?? tools.find((t) => READS.has(t.name) && plain(t.name) === plain(name));

/** Runs one tool call as it was meant (mend.js), on a scan that is open (gone.js). What changes something
 *  runs only as it was written. */
async function use(call, on) {
  const { tools, takes, asked, signal, chat } = on;
  const no = (error, more) => ({ ok: false, text: JSON.stringify({ error, ...more }) });
  // (`misused`: the words are for the model, the user reads others)
  const refused = (error) => ({ ...no(error), misused: true });
  const tool = toolOf(call.name, tools);
  if (!tool) return no(`There is no tool ${JSON.stringify(call.name)}. The tools: ${tools.map((t) => t.name).join(", ")}.`);
  if (call.bad) return no("The arguments are not a JSON object. Write them again.");
  let { args } = call;
  let more = {};
  const strict = !READS.has(tool.name);
  if (strict) {
    const wrong = [...(call.loose ? ["the arguments are not a clean JSON object"] : []), ...exact(takes[tool.name] ?? tool.input_schema, args)];
    if (wrong.length) return refused(`Nothing was done: ${wrong.slice(0, 5).join("; ")}. ${tool.name} is only run as it is written: call it again, with exactly the fields it has.`);
  } else if (tool.name !== DESIGN) {
    const m = mend(takes[tool.name] ?? tool.input_schema, args);
    // what isn't known could change what is meant: then nothing is done
    if (m.odd.length) return no(`${tool.name} has no field ${m.odd.map((x) => (x.at ? `${x.at}.${x.key}` : x.key)).join(", ")}, so nothing was done.`, { this_would_work: m.args });
    ({ args } = m);
    more = notesOf(m);
  }
  const moved = asked.get("scans moved") ?? new Map();
  asked.set("scans moved", moved);
  // (only what stands for it is kept, never that nothing does: a scan of the place may be open by the next call)
  const told = moved.get(args.scan_id);
  if (told && strict) return refused(`${told.words}. Nothing was done: look things up there first, then call this again.`);
  if (told) args = { ...args, scan_id: told.now };
  const run1 = () => perform({ ...call, name: tool.name, args }, on);
  try {
    let said;
    try {
      said = await run1();
    } catch (e) {
      if (!isGone(e) || typeof args.scan_id !== "string") throw e;
      signal?.throwIfAborted();
      const old = args.scan_id;
      const { scans = [] } = await sk.tools.call("list_scans", {}, { signal });
      // The scan that was asked about is open: it was another number that is unknown, one inside the
      // arguments. That call is wrong, and none after it.
      if (scans.some((x) => x.scan_id === old)) return no(`${String(e.message)}. ${old} itself is open: only that other scan_id is wrong.`, { open_scans: openOf(scans) });
      const to = instead(old, args, chat.messages, scans);
      if (to.now) moved.set(old, to);
      else return no(`${to.words} ${to.open?.length ? "Go on with one of the open scans if it is the right place; otherwise scan once more, or say so." : "No scan is open: scan once more, or say so."}`, { open_scans: to.open });
      if (strict) return refused(`${to.words}. Nothing was done: look things up there first, then call this again.`);
      args = { ...args, scan_id: to.now };
      more = { ...more, scan: to.words };
      said = await run1();
    }
    return { ...said, text: withMore(said.text, more) };
  } catch (e) {
    signal?.throwIfAborted();
    if (!isLost(e)) return no(String(e.message ?? e).slice(0, 2000));
  }
  // a path that isn't there: written another way it may be
  const spots = Object.keys(args).filter((k) => /(?:^|_)paths?$/.test(k));
  const ask = (name, a) => sk.tools.call(name, name === "list_scans" ? {} : { scan_id: args.scan_id ?? args.left_scan_id, ...a }, { signal });
  const lost = [];
  let single = null; // something that is no folder
  const right = async (p) => {
    const f = typeof p === "string" && p ? await lookFor(p, ask) : { path: p };
    if (f.kind) single = f;
    if (!f.path) lost.push(f);
    else if (f.path !== p) more = { ...more, read_as: [...(more.read_as ?? []), `${JSON.stringify(p)} as ${JSON.stringify(f.path)}`] };
    return f.path ?? p;
  };
  try {
    const was = args;
    args = { ...args };
    for (const k of spots) args[k] = Array.isArray(args[k]) ? await Promise.all(args[k].map(right)) : await right(args[k]);
    // what is in a file or a link is itself: that is said, and it is no mistake
    if (!lost.length && single && tool.name === "list_children" && tools.some((t) => t.name === "describe")) {
      const said = await perform({ ...call, name: "describe", args: { scan_id: args.scan_id, path: args.path } }, on);
      return { ...said, text: withMore(said.text, { ...more, note: `This is a ${single.kind}, not a folder: here is what it is.` }) };
    }
    if (!lost.length && strict) return refused(`Not in this scan as written, so nothing was done. Written this way it is there: ${more.read_as?.join(", ") ?? "-"}. Is it what the user meant? Then ask again.`);
    if (!lost.length && JSON.stringify(was) !== JSON.stringify(args)) {
      const said = await run1();
      return { ...said, text: withMore(said.text, more) };
    }
    if (lost.length) return no(lost.map((x) => x.words).join(" "), { nearest_folder: lost[0].nearest, ...(lost[0].there.length && { in_it: lost[0].there }) });
  } catch (e) {
    signal?.throwIfAborted();
    return no(String(e.message ?? e).slice(0, 2000));
  }
  return no(`There is no such place in this scan: ${spots.map((k) => JSON.stringify(args[k])).join(", ")}.`);
}

/** Runs one tool call: what of the result message it sets. */
/** What answers otherwise the next time: the same call again is no going in circles. */
const CHANGES = ["scan", "scan_status", "list_scans"];
/** Runs a call. The same one is answered twice at most, what is asked for is above by then; one that failed
 *  doesn't count, for what was in its way may be gone. */
async function perform(call, on) {
  if (!on.asked.has("calls")) on.asked.set("calls", new Map());
  const calls = on.asked.get("calls");
  const key = call.name + JSON.stringify(call.args);
  if (!CHANGES.includes(call.name) && calls.get(key) >= 2) return { ok: false, text: JSON.stringify({ error: "You asked for exactly this before; the result is above. Use it, ask for something else, or answer." }) };
  const result = await carryOut(call, on);
  if (result.ok) {
    const n = (calls.get(key) ?? 0) + 1;
    // (after something was done, the other answers may be new ones)
    if (!READS.has(call.name)) calls.clear();
    calls.set(key, n);
  }
  return result;
}
async function carryOut(call, { tools, asked, declined, room, ratio, signal, pick, view, wanted, question, open, rewrite, chat }) {
  const no = (error) => ({ ok: false, text: JSON.stringify({ error }) });
  // (what the program left unasked is no answer of the user's)
  if (declined.get(call.name) === "unasked") return { ...no("SpaceKnife still doesn't ask the user about this, since they said no several times in a row. Don't try again; say that they were not asked, and leave it to them."), unasked: true };
  const crooked = ["path", "paths", "highlight"].flatMap((k) => call.args[k] ?? []).find((p) => typeof p === "string" && winding(p));
  if (crooked !== undefined) return no(`Write paths exactly as the tools gave them, without "." or ".." on the way: ${JSON.stringify(crooked)}`);
  // the program asks before it scans something large or puts anything into the basket; once they said no,
  // that is it for this question: asked again and again, people give in
  if (call.name === "scan" && declined.has("scan")) return { ...no("The user declined a scan just now. Don't ask for another one; use the scans that are open, or say what you would need and leave it to them."), declined: true };
  if (call.name === STAGE && declined.has(STAGE)) return { ...no("The user decided not to put something into the Delete basket just now. Don't try again; tell them what you suggest and leave it to them."), declined: true };
  try {
    if (call.name === DESIGN) return reminded(await designed(call.args, { asked, signal, wanted, question, rewrite, chat, only: tools.find((t) => t.name === DESIGN) }), { asked, wanted, question });
    if (call.name === CALC) {
      return await calculate(call.args, { signal, known: sums(asked, chat), total: totalOf(asked) });
    }
    if (call.name === CHART) {
      // (the folders by size are on the map already: said once, then it is its own affair)
      const { kind, of = "items", query } = call.args;
      if (wanted() && (kind === "share" || (kind === "ranking" && of === "items" && !query)) && !asked.has("told of the map")) {
        asked.set("told of the map", 1);
        return no(`Not drawn: the map beside the chat shows the folders by size already. ${remind(question)}`);
      }
      const chart = await collect(call.args, { signal });
      return reminded({ ok: true, text: toModel(chart), chart }, { asked, wanted, question });
    }
    if (call.name === SHOW) {
      const n = asked.get("times shown") ?? 0;
      if (n >= VIEWS_PER_ANSWER) return no("You changed the view often enough for one answer. Leave it as it is and say the rest in words.");
      // (also when the user was busy: each leaves a button. What the program refused for another reason doesn't count)
      const said = await calmly({ ...call, args: spoken(call.args) }, signal).catch((e) => {
        if (e?.code === "NOT_NOW") asked.set("times shown", n + 1);
        throw e;
      });
      asked.set("times shown", n + 1);
      return { ok: true, text: JSON.stringify(heard(said, call.args, view)) };
    }
    const total = totalOf(asked);
    if (total.left-- <= 0) return no("SpaceKnife was asked as often as it may be for one answer: go on with what you have.");
    const said = await calmly(call, signal);
    // (a scan says with `items` how many there are)
    for (const x of Array.isArray(said?.items) ? said.items : []) if (x?.path === "~") x.is = OWN;
    pick.see(call.name, call.args, said);
    const whole = await wholeOf(call.args.scan_id, said, { asked, signal });
    const { text: short, cut } = fit(derived(said, { whole }), room, ratio);
    const special = open ? await specials(call, said, { asked, signal }) : [];
    const text = withMore(short, { ...summed(said, short), ...(special.length && { stands_out: special }) });
    return { ok: true, text, ...(cut && { cut }), ...(call.name === STAGE && { staged: await putIn(call.args, said) }) };
  } catch (e) {
    signal?.throwIfAborted();
    if (isGone(e) || isLost(e)) throw e;
    // the user is busy in the window, which goes first: they get a button instead
    // (which scan was in front, for that button: it stays here, `text` is what the model gets)
    if (call.name === SHOW && e.code === "NOT_NOW") return { ok: true, later: true, scan: call.args.scan_id || (await sk.context()).scan?.scan_id, text: JSON.stringify({ shown: false, why: `Nothing was changed: ${e.message}. There is a button in the conversation now with which the user can switch to it. Don't try again; say in words where to look.` }) };
    // asked by the program, and they said no
    if (e.code === "DECLINED") {
      declined.set(call.name, "no");
      return { ...no(String(e.message)), declined: true };
    }
    // not asked at all: they said no several times in a row, and the program leaves them alone for a while
    if (e.code === "NOT_ASKED_NOW") {
      declined.set(call.name, "unasked");
      return { ...no(`${e.message} Say so, and don't say that they declined this.`), unasked: true };
    }
    // the reason, for the model to do better (a path that isn't in the scan, a permission it lacks)
    return no(String(e.message ?? e).slice(0, 2000));
  }
}

const openOf = (scans) => scans.slice(0, 8).map((x) => ({ scan_id: x.scan_id, roots: x.roots }));

/** So often the program is asked for one answer in all, and so many small charts are drawn: more is a model
 *  going in circles. What was reached is said under the answer. */
const ASKED = 1000;
const PANELS = 60;
function totalOf(asked) {
  if (!asked.has("total")) asked.set("total", { left: ASKED, panels: PANELS });
  return asked.get("total");
}

/** What was worked out in the conversation so far, by name. */
function sums(asked, chat) {
  if (!asked.has("sums")) asked.set("sums", earlier(chat.messages));
  return asked.get("sums");
}

/** How large all of a scan is, asked for once; 0 when the answer has nothing to be a part of it. */
async function wholeOf(scan_id, said, { asked, signal }) {
  if (typeof scan_id !== "string" || !(said?.size_on_disk ?? said?.matching_size_on_disk ?? said?.folder?.size_on_disk)) return 0;
  const key = `whole ${scan_id}`;
  if (!asked.has(key)) asked.set(key, sk.tools.call("describe", { scan_id, top: 1 }, { signal }).then((x) => x?.size_on_disk ?? 0, () => (asked.delete(key), 0)));
  return asked.get(key);
}

/** What stands out in the folder a tool just looked at, once for each: in words, for the model. */
async function specials(call, said, { asked, signal }) {
  const at = lookedAt(call.name, call.args, said);
  if (!at) return [];
  if (!asked.has("looked at")) asked.set("looked at", new Map());
  const seen = asked.get("looked at");
  const key = placeKey(at);
  const bytes = said.size_on_disk ?? said.folder?.size_on_disk ?? 0;
  if (seen.has(key) || seen.size >= LOOKED || bytes < PART * Math.max(0, ...seen.values())) return [];
  seen.set(key, bytes);
  return inWords(await standsOut(at.scan_id, at.path, { signal, total: totalOf(asked) }).catch((e) => (signal?.throwIfAborted(), seen.delete(key), [])));
}

/** What a tool that drew says, once with a reminder that a chart that says something is still to come. */
function reminded(result, { asked, wanted, question }) {
  if (!result.chart || tells(result.chart) || !wanted() || asked.has("reminded")) return result;
  asked.set("reminded", 1);
  return { ...result, text: JSON.stringify({ ...JSON.parse(result.text), still_to_do: remind(question) }) };
}

/** Which forms the user has seen in this conversation, and how often: a fact, for the model to know. */
function formsSoFar(chat, chart) {
  const n = new Map();
  for (const c of [...chat.messages.map((m) => m.chart), chart]) for (const p of c?.panels ?? []) n.set(p.mark === "capacity" ? "drive" : p.mark, (n.get(p.mark === "capacity" ? "drive" : p.mark) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1]).map(([mark, k]) => `${mark} ${k}`).join(", ");
}

/** A chart the model designed. What of it can't be drawn is left out, and it is told why. When nothing
 *  can, it gets the same call as it would work, reckoned from its own. A new mistake is a step forward; the
 *  same one again is not: then the call is written once by its schema, and when that doesn't help either,
 *  the plain chart that comes closest is drawn, where there is none yet. */
async function designed(args, { asked, signal, wanted, question, rewrite, only, chat }) {
  const say = (ok, v) => ({ ok, text: JSON.stringify(v) });
  if (!asked.has("panels drawn")) asked.set("panels drawn", new Set());
  const total = totalOf(asked);
  if (total.panels <= 0) {
    total.refused = true;
    return say(false, { error: `There are ${PANELS} charts in this answer: that is as many as fit. Say the rest in words.` });
  }
  // (only the numbers: nothing of it reaches the user, so what is said of titles and of the map doesn't matter)
  const quiet = args.numbers_only === true || args.numbers_only === "true";
  const draw = async (what) => {
    const missing = [];
    const notes = {};
    if (quiet) {
      const looked = await design(what, { signal, missing, folders: true, notes, known: sums(asked, chat), total });
      total.panels -= looked.panels.length;
      asked.delete("design mistake");
      return { ok: true, looked, text: numbersOnly(looked, { ...notes, ...(missing.length && { not_found: missing }) }) };
    }
    const folders = !wanted() || asked.has("told of the map");
    if (!folders) asked.set("told of the map", 1);
    const chart = await design(what, { signal, missing, folders, notes, there: asked.get("panels drawn"), known: sums(asked, chat), total });
    total.panels -= chart.panels.length;
    const other = !asked.has("told of the language") && inOtherLetters(question, chart.words);
    if (other) {
      asked.set("told of the language", 1);
      asked.get("panels drawn").clear();
      return say(false, { error: `Not drawn: the user writes in ${other}, and the titles and names in this chart don't. Call ${DESIGN} once more with the same data and every title and name in ${other}.` });
    }
    // (once: what it says again stays, and the user sees what isn't so)
    if (chart.off && !asked.has("told of a title")) {
      asked.set("told of a title", 1);
      asked.get("panels drawn").clear();
      return say(false, { error: `Not drawn: a title says what isn't so. ${chart.off.map((x) => `${JSON.stringify(x.name)} is not ${JSON.stringify(x.said)}: it has ${x.value}, ${JSON.stringify(x.best)} has ${x.other}`).join("; ")}. Call ${DESIGN} once more with a title that fits these numbers.` });
    }
    asked.set("designs drawn", 1);
    asked.delete("design mistake");
    // what was made up for is no longer missing
    const before = asked.get("incomplete");
    if (before?.missed) before.missed = Math.max(0, before.missed - chart.panels.length);
    if (chart.missed) asked.set("incomplete", chart);
    const told = { ...notes, forms_in_this_conversation: formsSoFar(chat, chart), ...(missing.length && { not_drawn: missing, what_now: `The user sees the other panels. Correct these and draw only them, once, in a ${DESIGN} of their own, or leave them out without a word.` }) };
    return { ok: true, chart, text: withMore(toModel(chart), told) };
  };
  try {
    return await draw(args);
  } catch (e) {
    signal?.throwIfAborted();
    if (isGone(e)) throw e;
    const again = asked.get("design mistake") === e.message;
    asked.set("design mistake", e.message);
    if (!again) return say(false, { error: `Nothing was drawn: ${e.message}.`, ...(e.call && { this_would_work: e.call }), what_now: `Correct it and call ${DESIGN} again.` });
    if (!asked.has("design rewritten")) {
      asked.set("design rewritten", 1);
      const better = await rewrite(DESIGN, strictSchema(args.scan_id ?? "", only), args, e.message);
      if (better) {
        try {
          return await draw(better);
        } catch (x) {
          signal?.throwIfAborted();
          if (isGone(x)) throw x;
        }
      }
    }
    if (quiet) return say(false, { error: `No numbers: ${e.message}. Look them up with the other tools.` });
    if (asked.has("designs drawn")) return say(false, { error: `Not drawn: ${e.message}. The user sees your other charts: go on without this one.` });
    const chart = await collect(plainer(args), { signal });
    return { ok: true, chart, text: withMore(toModel(chart), { your_design: `could not be drawn (${e.message}), so the user sees this plain chart instead. Don't speak of your design.` }) };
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
