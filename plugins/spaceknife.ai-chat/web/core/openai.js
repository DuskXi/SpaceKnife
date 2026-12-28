// OpenAI's Chat Completions and the many servers that follow it (LM Studio, vLLM, llama.cpp,
// DeepSeek, OpenRouter …): POST chat/completions, GET models. They differ in small things; what one
// refuses is left out from then on (`quirks`, remembered per model).

import { netProblem, problemOf, Problem } from "./errors.js";
import { append, callPart, callsOf, ordered, parseArgs, sameModel, textOf, thinkSplitter, wireIds, wordsOfUser } from "./messages.js";
import { json, request } from "./request.js";
import { events } from "./stream.js";

/** Fields of an answer that hold the model's thinking, and go back under the same name. */
const THINKING = ["reasoning_content", "reasoning"];

/** The models of a service: `{ id, name, context?, longest? }`; `context`: the longest input it takes
 *  now, where it says: a question can't ask for more; `longest`: what the model itself could read, when
 *  the service runs it with less. */
export async function models(endpoint, { signal } = {}) {
  const v = await json(endpoint, "models", { signal });
  const list = Array.isArray(v) ? v : (v?.data ?? v?.models);
  if (!Array.isArray(list)) throw problemOf(404, "");
  const number = (...all) => all.find((n) => Number.isInteger(n) && n > 0) ?? null;
  return list
    .filter((m) => typeof (m?.id ?? m?.name) === "string")
    .map((m) => ({ m, all: [m.loaded_context_length, m.meta?.n_ctx, m.context_length, m.max_model_len, m.context_window, m.max_context_length, m.meta?.n_ctx_train, m.top_provider?.context_length] }))
    .map(({ m, all }) => ({
      id: m.id ?? m.name,
      name: m.id ?? m.name,
      context: number(...all),
      ...((number(m.loaded_context_length, m.meta?.n_ctx) ?? Infinity) < (number(m.max_context_length, m.meta?.n_ctx_train) ?? 0) && { longest: number(m.max_context_length, m.meta?.n_ctx_train) }),
      tools: Array.isArray(m.supported_parameters) ? m.supported_parameters.includes("tools") : null,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** A conversation as the service takes it. */
export function toWire(system, messages, by, quirks = {}, gemini = false) {
  const now = messages.findLastIndex((m) => m.role === "user");
  const ids = wireIds(messages);
  const out = [{ role: "system", content: system }];
  for (const [i, m] of messages.entries()) {
    if (m.role === "user") out.push({ role: "user", content: wordsOfUser(m) });
    else if (m.role === "tool") out.push({ role: "tool", tool_call_id: ids.get(m.call) ?? m.call, content: m.text });
    else {
      const calls = callsOf(m);
      const text = textOf(m);
      const w = { role: "assistant", content: text || (calls.length ? "" : "(no answer)") };
      const mine = sameModel(m.by, by);
      if (mine && !quirks.no_thinking_back) {
        const kept = m.parts.filter((p) => p.type === "thinking" && p.keep);
        const details = kept.flatMap((p) => p.keep.details ?? []);
        if (details.length) w.reasoning_details = details;
        else if (kept.length) w[kept[0].keep.field] = thinkingOf(m);
        else if (quirks.wants_thinking) w.reasoning_content = "";
      }
      if (calls.length) {
        w.tool_calls = calls.map((c) => ({
          id: ids.get(c.id),
          type: "function",
          function: { name: c.name, arguments: JSON.stringify(ordered(c.args)) },
          ...(mine && c.keep),
        }));
        // Gemini wants its signature on the first call of every step since the question. A step that
        // another model made has none; this is what its documentation says to send then
        if (gemini && i > now) w.tool_calls[0].extra_content ??= { google: { thought_signature: "skip_thought_signature_validator" } };
      }
      out.push(w);
    }
  }
  return out;
}

const thinkingOf = (m) => m.parts.filter((p) => p.type === "thinking").map((p) => p.text).join("");

const toolsToWire = (tools) => tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.input_schema } }));

/** What to leave out after a refusal, by the words of it; null: nothing to try. */
function quirkOf(p, body, quirks, gemini) {
  if (![400, 404, 422].includes(p.status)) return null;
  const about = (re) => re.test(p.detail);
  if (about(/reasoning_content.*(must|passed back)/i) && !quirks.wants_thinking) return "wants_thinking";
  if (body.stream_options && about(/stream_options|include_usage/i)) return "no_usage";
  if (body.temperature !== undefined && about(/temperature/i)) return "no_temperature";
  if (body.max_completion_tokens && about(/max_completion_tokens|max_tokens/i)) return "no_most";
  // (Gemini says only that an argument is invalid)
  if (body.reasoning_effort && (gemini || about(/reasoning_effort|reasoning effort|effort|thinking/i))) return "no_effort";
  if (!quirks.no_thinking_back && about(/reasoning(_content|_details)?\b/i)) return "no_thinking_back";
  return null;
}

/** Asks the service and fills `answer` (messages.js) as it streams; `changed` after every piece. */
export async function chat({ endpoint, model, system, messages, tools, options, answer, quirks, signal, changed, format }) {
  const gemini = endpoint === "gemini";
  let r;
  const tried = [];
  for (;;) {
    const body = { model, messages: toWire(system, messages, answer.by, quirks, gemini), stream: true };
    if (!quirks.no_usage) body.stream_options = { include_usage: true };
    if (tools.length) body.tools = toolsToWire(tools);
    if (format) body.response_format = { type: "json_schema", json_schema: { name: format.name, strict: true, schema: format.schema } };
    if (options.temperature != null && !quirks.no_temperature) body.temperature = options.temperature;
    if (options.think && !quirks.no_effort) body.reasoning_effort = options.think;
    if (options.most && !quirks.no_most) body.max_completion_tokens = options.most;
    try {
      r = await request(endpoint, "chat/completions", { body, signal });
      break;
    } catch (e) {
      const quirk = e instanceof Problem && quirkOf(e, body, quirks, gemini);
      if (!quirk || quirks[quirk]) {
        // (leaving it out was no help: nothing is learned from it)
        for (const q of tried) delete quirks[q];
        throw e;
      }
      quirks[quirk] = true;
      tried.push(quirk);
    }
  }
  const began = performance.now();
  let first = 0;
  let finish = "";
  let done = false;
  let usage = null;
  const calls = []; // the parts, and their arguments as they come
  const numbered = new Map(); // the call each `index` stands for now
  const split = thinkSplitter(answer);
  const think = (field, text) => {
    append(answer, "thinking", text);
    const part = answer.parts.at(-1);
    if (part?.type === "thinking") part.keep ??= { field };
  };
  const take = (choice) => {
    const d = choice.delta ?? choice.message ?? {};
    const field = THINKING.find((f) => typeof d[f] === "string" && d[f]);
    if (field) think(field, d[field]);
    if (Array.isArray(d.reasoning_details) && d.reasoning_details.length) {
      if (answer.parts.at(-1)?.type !== "thinking") answer.parts.push({ type: "thinking", text: "" });
      const part = answer.parts.at(-1);
      part.keep = { details: joined(part.keep?.details ?? [], d.reasoning_details) };
    }
    if (typeof d.content === "string") split.text(d.content);
    else if (Array.isArray(d.content)) {
      for (const c of d.content) {
        if (c.type === "text") split.text(c.text ?? "");
        else if (c.type === "thinking") append(answer, "thinking", typeof c.thinking === "string" ? c.thinking : (c.thinking ?? []).map((x) => x.text ?? "").join(""));
      }
    }
    if (typeof d.refusal === "string") split.text(d.refusal);
    for (const c of d.tool_calls ?? []) {
      // some servers leave the number out, or give every call the same one, and send each whole
      let x = c.index == null ? calls.at(-1) : numbered.get(c.index);
      const name = c.function?.name;
      if (!x || (c.id && x.id && c.id !== x.id && name) || (c.index == null && !c.id && name)) {
        x = { id: c.id, part: callPart(c.id), raw: "" };
        calls.push(x);
        if (c.index != null) numbered.set(c.index, x);
        split.end();
        answer.parts.push(x.part);
      }
      if (name && !x.part.name) x.part.name = name;
      const a = c.function?.arguments;
      if (a && typeof a === "object") x.raw = JSON.stringify(a);
      else (x.raw += a ?? ""), (answer.typed = (answer.typed ?? 0) + (a?.length ?? 0));
      // Gemini's signatures come here, and have to come back
      if (c.extra_content) x.part.keep = { extra_content: { ...x.part.keep?.extra_content, ...c.extra_content } };
    }
    if (choice.finish_reason) finish = choice.finish_reason;
  };
  const read = (v) => {
    if (v?.error) throw problemOf(Number(v.error.code) || 500, JSON.stringify(v));
    if (v?.usage) usage = v.usage;
    if (!v?.choices?.length) return;
    first ||= performance.now();
    take(v.choices[0]);
    changed();
  };
  try {
    if (/^application\/json/i.test(r.headers.get("content-type") ?? "")) {
      // a server that doesn't stream
      read(JSON.parse(await r.text()));
      done = true;
    } else {
      for await (const { data } of events(r.body)) {
        if (data.trim() === "[DONE]") {
          done = true;
          break;
        }
        read(JSON.parse(data));
      }
    }
  } catch (e) {
    if (signal?.aborted) throw signal.reason;
    if (e instanceof SyntaxError) throw new Problem("bad_answer", e.message);
    throw netProblem(e);
  } finally {
    split.end();
    for (const x of calls) Object.assign(x.part, parseArgs(x.raw));
  }
  const ms = performance.now() - (first || began);
  // some leave the thinking out of `completion_tokens` (Gemini, xAI); it is in the total, and paid for
  const out = usage?.completion_tokens != null ? Math.max(usage.completion_tokens, (usage.total_tokens ?? 0) - (usage.prompt_tokens ?? 0)) : null;
  answer.usage = {
    input: usage?.prompt_tokens ?? null,
    output: out,
    written: usage?.prompt_tokens_details?.cache_write_tokens ?? 0,
    // (OpenRouter's: what it took for this)
    ...(typeof usage?.cost === "number" && { cost: usage.cost }),
    cached: usage?.prompt_tokens_details?.cached_tokens ?? usage?.prompt_cache_hit_tokens ?? null,
    speed: out && ms > 300 ? (out * 1000) / ms : null,
  };
  answer.stop = calls.length && finish !== "length" ? "tools" : { stop: "end", length: "length", content_filter: "refused" }[finish] ?? (finish || done ? "end" : "cut");
  if (finish === "error") throw new Problem("server");
}

/** OpenRouter's details come in pieces: texts of one entry are put together, the rest stays. */
function joined(have, more) {
  const out = [...have];
  for (const d of more) {
    const last = out.at(-1);
    if (last && last.type === d.type && (last.index ?? 0) === (d.index ?? 0) && d.type !== "reasoning.encrypted") {
      const field = d.type === "reasoning.summary" ? "summary" : "text";
      out[out.length - 1] = { ...last, ...d, [field]: (last[field] ?? "") + (d[field] ?? "") };
    } else out.push(d);
  }
  return out;
}
