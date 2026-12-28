// Ollama's own interface (docs.ollama.com/api): chat as one JSON value a line, with the context
// size, thinking and what stays loaded set per request, which its OpenAI-compatible one can't; the
// models on disk, what they can do, what is loaded where, and downloads.

import { netProblem, problemOf, Problem } from "./errors.js";
import { append, callPart, callsOf, ordered, parseArgs, sameModel, textOf, thinkSplitter, wireIds, wordsOfUser } from "./messages.js";
import { json, request } from "./request.js";
import { jsonLines } from "./stream.js";

export const version = async (endpoint, { signal } = {}) => String((await json(endpoint, "api/version", { signal })).version ?? "");

/** The models on disk (and the cloud's that were added): `{ id, name, size, remote, params, tools }`. */
export async function models(endpoint, { signal } = {}) {
  const v = await json(endpoint, "api/tags", { signal });
  if (!Array.isArray(v?.models)) throw problemOf(404, "");
  return v.models
    .map((m) => ({
      id: m.model ?? m.name,
      name: m.name ?? m.model,
      size: m.size ?? 0,
      // (one of the cloud's: this Ollama hands the questions on)
      remote: !!m.remote_host || !!m.remote_model,
      params: [m.details?.parameter_size, m.details?.quantization_level].filter((x) => x && x !== "unknown").join(" "),
      tools: Array.isArray(m.capabilities) ? m.capabilities.includes("tools") : null,
      chat: !Array.isArray(m.capabilities) || !m.capabilities.length || m.capabilities.includes("completion"),
      context: null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** What a model can do: `{ context, serving, tools, think, kvPerToken, remote }`.
 *  `context`: the most the model itself can read; `serving`: how much Ollama would load it with now if
 *  nobody asks for a length, from the GPU's memory or its own settings. A question can ask for more than
 *  that. Only of the cloud's models it is the limit.
 *  `think`: the values it takes (`[false, true]`, `["low", …]`), null when it doesn't think. */
export async function details(endpoint, model, { signal } = {}) {
  const v = await json(endpoint, "api/show", { body: { model }, signal });
  const info = v.model_info ?? {};
  const arch = info["general.architecture"];
  const of = (k) => info[`${arch}.${k}`];
  const can = v.capabilities ?? [];
  let think = v.thinking?.values ?? (can.includes("thinking") ? (/gpt-?oss/i.test(`${arch} ${model}`) ? ["low", "medium", "high"] : [false, true]) : null);
  if (think && think.every((x) => x === false)) think = null;
  return {
    context: (v.remote_host || v.remote_model ? v.serving_context_length || of("context_length") : of("context_length") || v.serving_context_length) || null,
    serving: v.serving_context_length || null,
    tools: can.length ? can.includes("tools") : null,
    think,
    thinkDefault: v.thinking?.default ?? null,
    kvPerToken: kvPerToken(of),
    remote: !!v.remote_host || !!v.remote_model,
    billions: billions(v.details?.parameter_size),
  };
}

/** `8.2B` → 8.2, `137M` → 0.137; null when it isn't said. */
function billions(text) {
  const [, n, unit] = /^([\d.]+)\s*([KMBT])$/i.exec(text ?? "") ?? [];
  return n ? Number(n) * { K: 1e-6, M: 1e-3, B: 1, T: 1e3 }[unit.toUpperCase()] : null;
}

/** Memory one token of context takes, from the model's shape (keys and values of 2 bytes a number,
 *  as Ollama keeps them unless told otherwise); 0 when it doesn't say. An upper bound: models that
 *  slide a window over some layers take less. */
function kvPerToken(of) {
  const one = (v) => (Array.isArray(v) ? Math.max(0, ...v.filter(Number.isFinite)) : v);
  const layers = of("block_count");
  const heads = one(of("attention.head_count"));
  const kvHeads = one(of("attention.head_count_kv")) || heads;
  const width = of("attention.key_length") || (of("embedding_length") && heads ? of("embedding_length") / heads : 0);
  const each = 2 * 2 * layers * kvHeads * width;
  return Number.isFinite(each) ? each : 0;
}

/** What is loaded now: `{ id, size, vram, context, until }`; `size`: in all, `vram`: of it on the GPU. */
export async function loaded(endpoint, { signal } = {}) {
  const v = await json(endpoint, "api/ps", { signal });
  return (v?.models ?? []).map((m) => ({
    id: m.model ?? m.name,
    size: m.size ?? 0,
    vram: m.size_vram ?? 0,
    context: m.context_length || null,
    until: m.expires_at ? Date.parse(m.expires_at) || null : null,
  }));
}

/** Frees the memory a loaded model takes. */
export const unload = (endpoint, model, { signal } = {}) => json(endpoint, "api/chat", { body: { model, messages: [], keep_alive: 0, stream: false }, signal });

/** From this many parameters (in billions) on a model decides more by itself (services.js, chartsOf). */
export const ABLE = 20;

/** Whether Ollama has to load a model before it can answer with this context: another one is a new start. */
export async function cold(endpoint, model, context, { signal } = {}) {
  const m = here(await loaded(endpoint, { signal }), model);
  return !m || (!!context && !!m.context && m.context !== context);
}
export const here = (list, model) => list.find((x) => x.id === model || x.id === `${model}:latest`);

/** How much of a loaded model is on the GPU, 0 to 1; null when it isn't loaded. */
export async function onGpu(endpoint, model, { signal } = {}) {
  const m = here(await loaded(endpoint, { signal }), model);
  return m?.size ? Math.min(1, m.vram / m.size) : null;
}

/** The context to ask for when the user hasn't said: enough for tool results (Ollama's own default
 *  is 4k on a GPU of less than 24 GB, and what doesn't fit is dropped without a word), not more than
 *  the model has, and less or more where what was seen of the GPU says so. A large model looks into
 *  more and draws its own charts: twice as much, and never less than the usual. Where even a short one
 *  doesn't fit beside the model, it isn't made short for nothing. Not less than Ollama would take itself
 *  (`serving`), so far as that fits: it knows the GPU, and need not load the model anew.
 *  `seen`: the memory on the GPU, as learned from what was loaded: `{ least, about }`, bytes. */
export function autoContext({ context, serving, kvPerToken: kv, remote, billions: b }, { fileSize = 0, seen = {} } = {}) {
  if (remote) return null; // the cloud gives each model all it has
  const most = context || 131_072;
  // the weights as they are on disk, a tenth more for what computing takes
  const needs = (n) => fileSize * 1.1 + n * kv;
  const able = b >= ABLE;
  const fits = (n) => !(fileSize && kv && seen.about) || needs(n) <= seen.about;
  let n = able ? 32_768 : 16_384;
  const less = able ? 16_384 : 8192;
  if (!fits(n) && fits(less)) n = less;
  else {
    if (fileSize && kv && seen.least && !seen.about && needs(32_768) <= seen.least) n = 32_768;
    if (serving > n && (fits(serving) || !fits(n))) n = serving;
  }
  return Math.min(n, most);
}

/** What the loaded models say about the GPU's memory: when a part had to stay in main memory, what is
 *  on the GPU is about all there is; else at least that much. */
export function learnMemory(seen, list) {
  const vram = list.reduce((n, m) => n + m.vram, 0);
  if (!vram) return seen;
  if (list.some((m) => m.vram > 0 && m.vram < m.size * 0.99)) return { ...seen, about: vram };
  return { ...seen, least: Math.max(seen.least ?? 0, vram), about: seen.about && seen.about < vram ? undefined : seen.about };
}

export function toWire(system, messages, by) {
  const out = [{ role: "system", content: system }];
  // thinking goes back while the model is still at the same question, as in Ollama's examples; that
  // of earlier questions only takes up room
  const now = messages.findLastIndex((m) => m.role === "user");
  const ids = wireIds(messages);
  const theirs = new Set(messages.filter((m) => m.role === "assistant").flatMap((m) => callsOf(m).filter((c) => c.wire).map((c) => c.id)));
  messages.forEach((m, i) => {
    if (m.role === "user") out.push({ role: "user", content: wordsOfUser(m) });
    else if (m.role === "tool") out.push({ role: "tool", tool_name: m.name, ...(theirs.has(m.call) && { tool_call_id: ids.get(m.call) }), content: m.text });
    else {
      const calls = callsOf(m);
      const thinking = i > now && sameModel(m.by, by) ? m.parts.filter((p) => p.type === "thinking").map((p) => p.text).join("") : "";
      out.push({
        role: "assistant",
        content: textOf(m) || (calls.length ? "" : "(no answer)"),
        ...(thinking && { thinking }),
        ...(calls.length && { tool_calls: calls.map((c, index) => ({ ...(c.wire && { id: ids.get(c.id) }), type: "function", function: { index, name: c.name, arguments: ordered(c.args) } })) }),
      });
    }
  });
  return out;
}

export async function chat({ endpoint, model, system, messages, tools, options, context, answer, quirks, signal, changed, format }) {
  let r;
  for (;;) {
    const body = {
      model,
      messages: toWire(system, messages, answer.by),
      stream: true,
      // without these Ollama leaves out the oldest messages by itself when it gets too long, and
      // says nothing
      truncate: false,
      shift: false,
      options: {},
    };
    if (context) body.options.num_ctx = context;
    if (options.temperature != null) body.options.temperature = options.temperature;
    if (options.think !== "" && options.think != null && !quirks.no_think) body.think = options.think;
    if (options.keep) body.keep_alive = options.keep;
    if (format) body.format = format.schema;
    if (options.most) body.options.num_predict = options.most;
    if (tools.length) body.tools = tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.input_schema } }));
    try {
      r = await request(endpoint, "api/chat", { body, signal });
      break;
    } catch (e) {
      if (!(e instanceof Problem) || quirks.no_think || body.think === undefined || !/think/i.test(e.detail)) throw e;
      quirks.no_think = true;
    }
  }
  const split = thinkSplitter(answer);
  let last = null;
  let calls = 0;
  try {
    for await (const v of jsonLines(r.body)) {
      if (v.error) throw problemOf(v.status ?? 500, JSON.stringify(v));
      const m = v.message ?? {};
      append(answer, "thinking", m.thinking ?? "");
      if (m.content) split.text(m.content);
      for (const c of m.tool_calls ?? []) {
        split.end();
        answer.parts.push({ ...callPart(c.id ?? c.function?.id, c.function?.name), ...parseArgs(c.function?.arguments) });
        calls++;
      }
      changed();
      if (v.done) {
        last = v;
        break;
      }
    }
  } catch (e) {
    if (signal?.aborted) throw signal.reason;
    if (e instanceof SyntaxError) throw new Problem("bad_answer", e.message);
    throw netProblem(e);
  } finally {
    split.end();
  }
  // durations are nanoseconds
  answer.usage = {
    input: last?.prompt_eval_count ?? null,
    output: last?.eval_count ?? null,
    cached: last?.prompt_eval_cached_count ?? null,
    speed: last?.eval_count && last?.eval_duration ? (last.eval_count * 1e9) / last.eval_duration : null,
    load: last?.load_duration ? last.load_duration / 1e6 : null,
    // how long it read and wrote, in milliseconds
    readMs: last?.prompt_eval_duration ? last.prompt_eval_duration / 1e6 : null,
    writeMs: last?.eval_duration ? last.eval_duration / 1e6 : null,
  };
  answer.stop = calls ? "tools" : !last ? "cut" : last.done_reason === "length" ? "length" : "end";
}

/** How large a model of Ollama's library is, before it is downloaded: the sizes in its manifest.
 *  Null for one from elsewhere (`hf.co/…`). */
export async function sizeOf(model, { signal } = {}) {
  const m = /^(?:(?:registry\.)?ollama\.(?:ai|com)\/)?(?:([\w-][\w.-]*)\/)?([\w-][\w.-]*)(?::([\w.-]+))?$/.exec(model);
  if (!m || (m[1]?.includes(".") ?? false)) return null;
  const [, owner = "library", name, tag = "latest"] = m;
  const v = await json("ollama-library", `v2/${owner}/${name}/manifests/${tag}`, { signal, headers: { accept: "application/vnd.docker.distribution.manifest.v2+json" } });
  const size = [v?.config, ...(v?.layers ?? [])].reduce((n, l) => n + (l?.size ?? 0), 0);
  return size || null;
}

/** Downloads a model; `progress({ status, total, done })` in bytes over all its parts. Stopped and
 *  asked for again it goes on where it was. */
export async function pull(endpoint, model, { signal, progress }) {
  const parts = new Map();
  for (let again = 0; ; again++) {
    const r = await request(endpoint, "api/pull", { body: { model, stream: true }, signal });
    try {
      for await (const v of jsonLines(r.body)) {
        if (v.error) throw problemOf(/not exist|not found|manifest/i.test(v.error) ? 404 : 500, JSON.stringify({ error: `model: ${v.error}` }));
        if (v.digest && v.total) parts.set(v.digest, { total: v.total, done: v.completed ?? 0 });
        const all = [...parts.values()];
        progress({ status: v.status ?? "", total: all.reduce((n, p) => n + p.total, 0), done: all.reduce((n, p) => n + p.done, 0) });
        if (v.status === "success") return;
      }
      throw new Problem("cut");
    } catch (e) {
      if (signal?.aborted) throw signal.reason;
      const p = netProblem(e);
      // an answer has an end here (32 MB): hours of progress can reach it
      if (p.kind !== "too_large" || again >= 20) throw p;
    }
  }
}
