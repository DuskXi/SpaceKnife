// The model services: what each is called with the program (plugin.toml: endpoint, secret), and what
// the rest of the plugin asks of it, whichever it is.

import { config } from "./config.js";
import * as ollama from "./ollama.js";
import * as openai from "./openai.js";

/** Taken for a service that doesn't say how much its models read: most of today's read more, and a
 *  user who knows can say so. */
export const ASSUMED = 32_768;

/** Values of `reasoning_effort`; which of them a model takes, only the service knows. */
const EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh"];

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
      const auto = ollama.autoContext(d, { fileSize: size, seen: config.learned.gpu });
      return { most: d.context, auto, tools: d.tools, think: d.think, thinkDefault: d.thinkDefault, remote: d.remote, kvPerToken: d.kvPerToken, size };
    },
    /** What is asked for with `num_ctx`; null: nothing (the cloud's own). */
    limit: (facts, chosen) => ({ limit: chosen || facts.auto || facts.most || ASSUMED, ask: chosen || facts.auto, from: chosen ? "user" : facts.auto ? "auto" : "service" }),
    chat: ollama.chat,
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
      return { most: m?.context ?? null, auto: null, tools: m?.tools ?? null, think: EFFORTS, thinkDefault: null, remote: true };
    },
    limit(facts, chosen, learned) {
      if (chosen) return { limit: chosen, ask: null, from: "user" };
      if (learned.limit) return { limit: learned.limit, ask: null, from: "service" };
      return facts.most ? { limit: facts.most, ask: null, from: "service" } : { limit: ASSUMED, ask: null, from: "assumed" };
    },
    chat: openai.chat,
  },
};

/** The lists as last read, by service. */
export const listed = {};

export async function list(service, o) {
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

/** How long the model's input may be here: `{ limit, ask, from }`. */
export const limitOf = (by, facts) => SERVICES[by.service].limit(facts, config.options(by).context, config.of(by));
