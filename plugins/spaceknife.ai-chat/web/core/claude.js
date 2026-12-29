// Claude's own Messages API (platform.claude.com/docs): POST v1/messages as server-sent events, GET
// v1/models. Not its OpenAI-compatible layer, which has no prompt caching and is meant for trying
// things out.
//
// Three things are Claude's own:
// - Thinking goes back exactly as it came, with its signature. A signature stands for everything
//   before it (system prompt, tools, messages): when one of those changed, the block is left out, or
//   the request would be refused. `answer.prefix` says what stood before an answer (agent.js).
// - All results of one answer's calls are in one message.
// - Caching: what was sent before costs a fraction the next time.

import { netProblem, problemOf, Problem } from "./errors.js";
import { callPart, ordered, parseArgs, sameModel, wordsOfUser } from "./messages.js";
import { json, request } from "./request.js";
import { events } from "./stream.js";

const VERSION = { "anthropic-version": "2026-10-21" };
/** The longest answer asked for; a model's own maximum may be lower. */
const LONGEST = 64_000;
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

export async function models(endpoint, { signal } = {}) {
  const v = await json(endpoint, "v1/models?limit=1000", { signal, headers: VERSION });
  if (!Array.isArray(v?.data)) throw problemOf(404, "");
  return v.data.map((m) => {
    const can = m.capabilities ?? {};
    const types = can.thinking?.types ?? {};
    const think = EFFORTS.filter((e) => can.effort?.[e]?.supported);
    if (think.length && types.disabled?.supported) think.unshift("off");
    return { id: m.id, name: m.display_name || m.id, context: m.max_input_tokens || null, longest: m.max_tokens || null, tools: null, think, adaptive: !!types.adaptive?.supported };
  });
}

/** Ids of calls as Claude takes them: letters, digits, `_`, `-`, and none twice (other services'
 *  answers may be in the same conversation). */
function callIds() {
  const taken = new Set();
  let now = new Map(); // of the answer whose results come next
  return {
    answer: () => (now = new Map()),
    call({ id, wire }) {
      const plain = (wire ?? id).replace(/[^\w-]/g, "_") || "call";
      let out = plain;
      for (let n = 2; taken.has(out); n++) out = `${plain}_${n}`;
      taken.add(out);
      now.set(id, out);
      return out;
    },
    result: (id) => now.get(id) ?? id,
  };
}

/** The messages as Claude takes them. `prefix`: what stands before all of them now. */
export function toWire(messages, by, prefix) {
  const out = [];
  const ids = callIds();
  const user = (block) => {
    if (out.at(-1)?.role === "user") out.at(-1).content.push(block);
    else out.push({ role: "user", content: [block] });
  };
  for (const m of messages) {
    if (m.role === "user") user({ type: "text", text: wordsOfUser(m) });
    else if (m.role === "tool") user({ type: "tool_result", tool_use_id: ids.result(m.call), content: m.text, ...(!m.ok && { is_error: true }) });
    else {
      ids.answer();
      const mine = sameModel(m.by, by) && m.prefix === prefix && !m.unbound;
      const content = [];
      for (const p of m.parts) {
        if (p.type === "call") content.push({ type: "tool_use", id: ids.call(p), name: p.name, input: ordered(p.args) });
        else if (p.type === "text") p.text.trim() && content.push({ type: "text", text: p.text });
        else if (mine && p.keep?.redacted) content.push({ type: "redacted_thinking", data: p.keep.redacted });
        else if (mine && p.keep?.signature) content.push({ type: "thinking", thinking: p.text, signature: p.keep.signature });
      }
      // only thinking, or nothing that may go back
      if (!content.some((c) => c.type === "text" || c.type === "tool_use")) content.push({ type: "text", text: "(no answer)" });
      out.push({ role: "assistant", content });
    }
  }
  return out;
}

/** An error in the stream, as if it had come as the answer's status. */
const STATUS = { invalid_request_error: 400, authentication_error: 401, billing_error: 402, permission_error: 403, not_found_error: 404, request_too_large: 413, rate_limit_error: 429, api_error: 500, timeout_error: 504, overloaded_error: 529 };

const STOPS = { end_turn: "end", stop_sequence: "end", tool_use: "tools", max_tokens: "length", model_context_window_exceeded: "length", refusal: "refused" };

/** The usage as every service's is here: `input` is all of it, with what was `cached` and `written` to
 *  the cache; `hour`: what of that is kept for an hour, which costs more. */
function asUsage(u) {
  const [read, written] = [u.cache_read_input_tokens ?? 0, u.cache_creation_input_tokens ?? 0];
  return { input: u.input_tokens != null ? u.input_tokens + read + written : null, output: u.output_tokens ?? null, cached: read, written, hour: u.cache_creation?.ephemeral_1h_input_tokens ?? 0, speed: null };
}

export async function chat({ endpoint, model, system, messages, tools, options, facts, answer, signal, changed, format }) {
  const cache = { type: "ephemeral" };
  let r;
  for (let again = false; ; again = true) {
    const body = {
      model,
      max_tokens: Math.min(facts?.longest ?? 32_000, options.most ?? LONGEST),
      stream: true,
      // the part that is the same in every conversation, and (`cache_control` of the whole) all that
      // came before in this one
      system: [{ type: "text", text: system, cache_control: cache }],
      cache_control: cache,
      messages: toWire(messages, answer.by, answer.prefix),
    };
    if (tools.length) body.tools = tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema }));
    if (options.think === "off") body.thinking = { type: "disabled" };
    else {
      if (facts?.adaptive) body.thinking = { type: "adaptive", display: "summarized" };
      if (options.think) body.output_config = { effort: options.think };
    }
    if (format) body.output_config = { ...body.output_config, format: { type: "json_schema", schema: format.schema } };
    try {
      r = await request(endpoint, "v1/messages", { body, signal, headers: VERSION });
      break;
    } catch (e) {
      // thinking that belongs to another beginning, in a way `prefix` didn't show: none of what
      // there is goes back any more (what comes from now on does)
      if (again || !(e instanceof Problem) || e.status !== 400 || !/bound to a different|thinking.*(block|signature)|signature/i.test(e.detail)) throw e;
      for (const m of messages) if (m.role === "assistant") m.unbound = true;
    }
  }
  const blocks = new Map(); // by index: the part, and a call's arguments as they come
  const began = performance.now();
  let usage = {};
  let stop = null;
  try {
    for await (const { data } of events(r.body)) {
      const v = JSON.parse(data);
      if (v.type === "error") throw problemOf(STATUS[v.error?.type] ?? 500, data);
      if (v.type === "message_start") answer.usage = asUsage((usage = { ...v.message?.usage })); // (all there is, should it be stopped)
      else if (v.type === "content_block_start") {
        const b = v.content_block;
        let part = null;
        if (b.type === "text") part = { type: "text", text: b.text ?? "" };
        else if (b.type === "thinking") part = { type: "thinking", text: b.thinking ?? "", keep: { signature: b.signature ?? "" } };
        else if (b.type === "redacted_thinking") part = { type: "thinking", text: "", keep: { redacted: b.data } };
        else if (b.type === "tool_use") part = callPart(b.id, b.name, b.input ?? {});
        if (!part) continue;
        answer.parts.push(part);
        blocks.set(v.index, { part, raw: "" });
      } else if (v.type === "content_block_delta") {
        const b = blocks.get(v.index);
        const d = v.delta;
        if (!b) continue;
        if (d.type === "text_delta") b.part.text += d.text;
        else if (d.type === "thinking_delta") b.part.text += d.thinking;
        else if (d.type === "signature_delta") b.part.keep.signature += d.signature;
        else if (d.type === "input_json_delta") (b.raw += d.partial_json), (answer.typed = (answer.typed ?? 0) + d.partial_json.length);
      } else if (v.type === "message_delta") {
        stop = v.delta?.stop_reason ?? stop;
        Object.assign(usage, v.usage); // cumulative
      } else if (v.type === "message_stop") break;
      else continue; // ping, and what is added later
      changed();
    }
  } catch (e) {
    if (signal?.aborted) throw signal.reason;
    if (e instanceof SyntaxError) throw new Problem("bad_answer", e.message);
    throw netProblem(e);
  } finally {
    for (const b of blocks.values()) if (b.part.type === "call" && b.raw) Object.assign(b.part, parseArgs(b.raw));
    // a block that was cut off has no signature, and can't go back
    answer.parts = answer.parts.filter((p) => p.type !== "text" || p.text);
  }
  const ms = performance.now() - began;
  answer.usage = asUsage(usage);
  answer.usage.speed = answer.usage.output && ms > 300 ? (answer.usage.output * 1000) / ms : null;
  answer.stop = stop === null ? "cut" : (STOPS[stop] ?? "end");
}
