// What a million tokens cost, by service and model. A list comes with the plugin (pricelist.js, made by
// tools/ai_prices.mjs); a newer one is fetched only when the user presses the button for it, and the
// user's own prices go before both. The list from outside is someone else's data: only names and
// numbers of the expected kind are taken from it, and none of it goes to a model.

import { config } from "./config.js";
import { Problem } from "./errors.js";
import { PRICES } from "./pricelist.js";
import { request } from "./request.js";

/** The provider's name at models.dev → the hosts its interface is at. Its prices count for these only:
 *  a model of the same name elsewhere may cost anything. */
export const PROVIDERS = {
  anthropic: ["api.anthropic.com"],
  google: ["generativelanguage.googleapis.com"],
  openai: ["api.openai.com"],
  deepseek: ["api.deepseek.com"],
  openrouter: ["openrouter.ai"],
  groq: ["api.groq.com"],
  mistral: ["api.mistral.ai"],
  xai: ["api.x.ai"],
  togetherai: ["api.together.xyz", "api.together.ai"],
  "fireworks-ai": ["api.fireworks.ai"],
  cerebras: ["api.cerebras.ai"],
  perplexity: ["api.perplexity.ai"],
  moonshotai: ["api.moonshot.ai"],
  "moonshotai-cn": ["api.moonshot.cn"],
  alibaba: ["dashscope-intl.aliyuncs.com"],
  "alibaba-cn": ["dashscope.aliyuncs.com"],
  siliconflow: ["api.siliconflow.com"],
  "siliconflow-cn": ["api.siliconflow.cn"],
  zhipuai: ["open.bigmodel.cn"],
  zai: ["api.z.ai"],
  volcengine: ["ark.cn-beijing.volces.com"],
};

/** Dollars for a million tokens; the dearest there are cost some hundreds. */
const ok = (n) => typeof n === "number" && n >= 0 && n <= 10_000;
const four = (c) => [c.input, c.output, ok(c.cache_read) ? c.cache_read : null, ok(c.cache_write) ? c.cache_write : null];

/** `[input, output, cache read, cache write, …tiers]`, or null where the price can't be told. */
function row(m) {
  const c = m?.cost;
  if (!c || !ok(c.input) || !ok(c.output) || !Array.isArray(m.modalities?.output) || !m.modalities.output.includes("text")) return null;
  // the free ones, and those whose price isn't known: both are 0 there
  if (!c.input && !c.output) return null;
  const size = (n) => Number.isInteger(n) && n > 0 && n < 1e8;
  let tiers = (Array.isArray(c.tiers) ? c.tiers : []).filter((x) => x?.tier?.type === "context" && size(x.tier.size) && ok(x.input) && ok(x.output)).map((x) => [x.tier.size, ...four(x)]);
  const over = c.context_over_200k;
  if (!tiers.length && over && ok(over.input) && ok(over.output)) tiers = [[200_000, ...four(over)]];
  return [...four(c), ...tiers.sort((a, b) => a[0] - b[0]).slice(0, 5)];
}

/** Without these it isn't the list it should be; another provider may well have left it. */
const MUST = ["anthropic", "google", "openai"];

/** What is kept of models.dev's list: `{ provider: { model: row } }`. Throws when it isn't that list. */
export function chosen(all) {
  const out = {};
  for (const p of Object.keys(PROVIDERS)) {
    const models = all && Object.hasOwn(all, p) ? all[p]?.models : null;
    const list = Object.values(models && typeof models === "object" ? models : {})
      .slice(0, 3000)
      .flatMap((m) => {
        const r = typeof m?.id === "string" && /^[\w./:@+~-]{1,120}$/.test(m.id) ? row(m) : null;
        return r ? [[m.id, r]] : [];
      });
    if (!list.length && MUST.includes(p)) throw new Error(p);
    out[p] = Object.fromEntries(list.sort(([a], [b]) => (a < b ? -1 : 1)));
  }
  return out;
}

/** How two lists differ: `{ changed, added, gone }`. */
export function differ(was, now) {
  const flat = (l) => new Map(Object.entries(l).flatMap(([p, ms]) => Object.entries(ms).map(([id, r]) => [`${p} ${id}`, JSON.stringify(r)])));
  const [a, b] = [flat(was), flat(now)];
  let [changed, added] = [0, 0];
  for (const [k, r] of b) if (!a.has(k)) added++;
    else if (a.get(k) !== r) changed++;
  return { changed, added, gone: [...a.keys()].filter((k) => !b.has(k)).length };
}

const KEY = "prices";
const HOSTS = new Map(Object.entries(PROVIDERS).flatMap(([p, hosts]) => hosts.map((h) => [h, p])));

export const prices = {
  /** the one that was fetched: `{ date, models }`; null: none */
  fetched: null,

  async load() {
    this.fetched = (await sk.store.get(KEY).catch(() => null)) ?? null;
  },

  /** The one in use: the newer. `{ date, models }` */
  get list() {
    return this.fetched && this.fetched.date > PRICES.date ? this.fetched : PRICES;
  },

  count: (list) => Object.values(list.models).reduce((n, l) => n + Object.keys(l).length, 0),

  /** Fetches the list, for the user pressed the button; resolves with how it differs from the one in
   *  use before. Whatever goes wrong, that one stays. */
  async sync({ signal } = {}) {
    const r = await request("prices", "api.json", { signal });
    let models;
    try {
      models = chosen(JSON.parse(await r.text()));
    } catch (e) {
      if (signal?.aborted) throw signal.reason;
      throw new Problem("bad_answer", "");
    }
    const was = this.list;
    const now = { date: new Date().toISOString().slice(0, 10), models };
    await sk.store.set(KEY, now);
    this.fetched = now;
    return differ(was.models, models);
  },

  /** Back to the one that came with the plugin. */
  async restore() {
    this.fetched = null;
    await sk.store.delete(KEY);
  },

  own: (host, model) => config.settings.prices[`${host} ${model}`] ?? null,

  /** The price of a model at a host: `{ row, date?, from }`, `from`: "own" (the user's) or "list"; null
   *  when it isn't known. Never guessed from the model's name alone. */
  of(host, model) {
    if (!host || !model) return null;
    const own = this.own(host, model);
    if (own) return { row: own, from: "own" };
    const p = HOSTS.get(host);
    const id = model.replace(/^models\//, "");
    const { date, models } = this.list;
    return p && Object.hasOwn(models[p] ?? {}, id) ? { row: models[p][id], date, from: "list" } : null;
  },

  /** By its name in the list, `provider/model`. */
  named(name) {
    const p = name.slice(0, name.indexOf("/"));
    return this.of(PROVIDERS[p]?.[0], name.slice(p.length + 1));
  },
};
