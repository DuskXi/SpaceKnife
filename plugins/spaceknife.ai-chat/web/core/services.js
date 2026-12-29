// The model services: what each is called with the program (plugin.toml: endpoint, secret), and what
// the rest of the plugin asks of it, whichever it is.

import * as claude from "./claude.js";
import { config } from "./config.js";
import { Problem } from "./errors.js";
import * as ollama from "./ollama.js";
import * as openai from "./openai.js";

/** Taken for a service that doesn't say how much its models read: most of today's read more, and a
 *  user who knows can say so. */
export const ASSUMED = 32_768;

/** A context shorter than this gets the short list of tools. */
export const SMALL = 12_000;

/** Values of `reasoning_effort`; which of them a model takes, only the service knows. */
const EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh"];

/** The longest input: the user's word, else the service's, else `assumed`. */
function said(facts, chosen, learned, assumed) {
  if (chosen) return { limit: chosen, ask: null, from: "user" };
  const most = learned.limit ?? facts.most;
  return most ? { limit: most, ask: null, from: "service" } : { limit: assumed, ask: null, from: "assumed" };
}

export const SERVICES = {
  ollama: {
    id: "ollama",
    endpoint: "ollama",
    secret: "ollama-key",
    /** most users need no key */
    keyless: true,
    models: (o) => ollama.models("ollama", o),
    async facts(model, o) {
      const [d, loaded] = await Promise.all([ollama.details("ollama", model, o), ollama.loaded("ollama", o).catch(() => [])]);
      config.learned.gpu = ollama.learnMemory(config.learned.gpu ?? {}, loaded);
      const size = listed.ollama?.find((m) => m.id === model || m.name === model)?.size ?? 0;
      // what a context takes, as it was seen once the model was loaded: many keep it only for some layers
      const now = ollama.here(loaded, model);
      const seen = now?.context >= 4096 && size ? Math.max(0, now.size - size) / now.context : null;
      if (seen !== null) (config.learned.kv ??= {})[model] = seen;
      const kv = config.learned.kv?.[model];
      if (kv != null && (!d.kvPerToken || kv < d.kvPerToken)) d.kvPerToken = kv;
      const auto = ollama.autoContext(d, { fileSize: size, seen: config.learned.gpu });
      return { most: d.context, serving: d.serving, auto, tools: d.tools, think: d.think, thinkDefault: d.thinkDefault, remote: d.remote, billions: d.billions, kvPerToken: d.kvPerToken, measured: kv != null, size };
    },
    /** What is asked for with `num_ctx`; null: nothing (the cloud's own). */
    limit: (facts, chosen) => ({ limit: chosen || facts.auto || facts.most || ASSUMED, ask: chosen || facts.auto, from: chosen ? "user" : facts.auto ? "auto" : "service" }),
    chat: ollama.chat,
    /** On the user's own machine: whether the model must be loaded first, and how much of it is on the GPU. */
    cold: (model, ask, o) => ollama.cold("ollama", model, ask, o),
    onGpu: (model, o) => ollama.onGpu("ollama", model, o),
  },
  claude: {
    id: "claude",
    endpoint: "claude",
    secret: "claude-key",
    keyless: false,
    /** the address is the plugin's, not the user's to enter */
    fixed: true,
    models: (o) => claude.models("claude", o),
    async facts(model, o) {
      const m = (listed.claude ?? (await list("claude", o))).find((x) => x.id === model);
      // (since version 2026-10-21 of its interface it takes no temperature)
      return { most: m?.context ?? null, auto: null, tools: true, think: m?.think ?? [], thinkDefault: null, remote: true, longest: m?.longest ?? null, adaptive: m?.adaptive ?? false, temperature: false };
    },
    limit: (facts, chosen, learned) => said(facts, chosen, learned, 200_000),
    chat: claude.chat,
  },
  gemini: {
    id: "gemini",
    endpoint: "gemini",
    secret: "gemini-key",
    keyless: false,
    fixed: true,
    /** its OpenAI-compatible interface: it lists everything, also what makes pictures and sounds */
    models: async (o) => (await openai.models("gemini", o)).filter((m) => !/embedding|imagen|veo|lyria|tts|image|audio|live|aqa|robotics/i.test(m.id)).map((m) => ({ ...m, name: m.id.replace(/^models\//, "") })),
    facts: async () => ({ most: null, auto: null, tools: null, think: EFFORTS, thinkDefault: null, remote: true }),
    // it doesn't say there how much its models read; the Gemini ones a million, others may read less
    limit: (facts, chosen, learned) => said(facts, chosen, learned, /gemini/i.test(config.by.model) ? 1_000_000 : ASSUMED),
    chat: openai.chat,
  },
  openai: {
    id: "openai",
    endpoint: "openai",
    secret: "openai-key",
    keyless: false,
    models: (o) => openai.models("openai", o),
    async facts(model, o) {
      // (a service without a list still answers questions)
      const m = (listed.openai ?? (await list("openai", o).catch(() => []))).find((x) => x.id === model);
      return { most: m?.context ?? null, longest: m?.longest ?? null, auto: null, tools: m?.tools ?? null, think: EFFORTS, thinkDefault: null, remote: true };
    },
    limit: (facts, chosen, learned) => said(facts, chosen, learned, ASSUMED),
    chat: openai.chat,
  },
};

/** Whether a model of Ollama is one of its cloud's: the Ollama on this computer lists it, and hands
 *  what it is asked on to ollama.com. */
export const isCloud = (model, facts = null) => !!facts?.remote || !!listed.ollama?.find((m) => m.id === model || m.name === model)?.remote || /[:-]cloud$/i.test(model);

/** Throws while something is missing without which a service can't be asked: its address (not entered,
 *  or not agreed to), or the key of one that never answers without. Nothing goes out then: not the
 *  question with its file names, and not what it has for models. Asked right before every request
 *  too: the user can take either away at any time. */
export async function ready(by) {
  const service = SERVICES[by.service];
  if (!service) return;
  if (!(await sk.endpoints.get(service.endpoint))) throw new Problem("address_missing");
  if (service.fixed && !(await sk.secrets.has(service.secret))) throw new Problem("no_key");
}

/** Where what is asked of a model goes: `{ id, host, reach, cloud }`; two with the same `id` go to the
 *  same place. `host` is null while the address is missing. */
export async function goesTo(by, facts = null) {
  const service = SERVICES[by.service];
  if (!service) return null;
  const at = await sk.endpoints.get(service.endpoint).catch(() => null);
  const cloud = by.service === "ollama" && isCloud(by.model, facts);
  return { id: `${by.service} ${at?.host ?? ""}${cloud ? " cloud" : ""}`, host: at?.host ?? null, reach: at?.reach ?? null, cloud };
}

/** Whether a conversation has something in it that was not meant for a place (`goesTo`) so far: any
 *  question before, answered or not, since it goes along with what was looked up for it. */
export const newTo = (chat, place) => !!place && chat.messages.some((m) => m.role === "user") && meantFor(chat, place) !== place.id;

/** Which place a conversation was meant for so far; `place` itself when nothing says otherwise. */
export function meantFor(chat, place) {
  const last = chat.messages.findLast((m) => m.role === "assistant" && (m.to || m.parts.length));
  return chat.to ?? last?.to ?? (last?.by.service ? `${last.by.service} ${place?.host ?? ""}` : place?.id);
}

/** The lists as last read, by service. */
export const listed = {};

export async function list(service, o) {
  await ready({ service });
  listed[service] = await SERVICES[service].models(o);
  return listed[service];
}

const known = new Map();

/** What is known of a model, asked once until `forget`. */
export async function factsOf(by, o) {
  const key = config.key(by);
  let f = known.get(key);
  if (!f) {
    f = await SERVICES[by.service].facts(by.model, o);
    known.set(key, f);
  }
  return f;
}

export const forget = () => known.clear();

/** Fewer parameters (in billions) than this, on the user's own machine: it had better not decide too
 *  much at once. */
const { ABLE } = ollama;

/** Who decides about the charts of an answer: "eager" (the model, and an open question gets a set of
 *  them unasked), "model" (the model, where one is needed), "auto" (the plugin
 *  draws what was looked up: small models of one's own, and all that can't call tools) or "off".
 *  The user's word first. */
export function chartsOf(by, facts, limit, place) {
  const { charts } = config.options(by);
  const tools = facts.tools !== false && config.of(by).tools !== false;
  if (charts === "off" || (charts === "model" && tools)) return charts;
  if (charts === "auto" || !tools || limit < SMALL) return "auto";
  const own = !SERVICES[by.service]?.fixed && !place?.cloud && ["loopback", "lan"].includes(place?.reach);
  return own && !(facts.billions >= ABLE) ? "auto" : "eager";
}

/** How long the model's input may be here: `{ limit, ask, from }`. */
export const limitOf = (by, facts) => SERVICES[by.service].limit(facts, config.options(by).context, config.of(by));
