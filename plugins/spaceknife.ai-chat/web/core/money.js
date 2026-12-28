// What an answer cost, or, for a model on the user's own machine, what the same tokens would have cost
// elsewhere. Worked out for each request by itself (its length decides the tier), kept with the answer
// as it was then, and added up by month. None of it goes to a model or anywhere else.
//
//   cost: { usd | saved, rate, from, date?, least? }
//       usd: dollars spent; saved: dollars not spent, a guess
//       rate: [input, output, cache read, cache write] for a million tokens, as used
//       from: "list", "own" (the user's price), "service" (it said so itself) or, for `saved`, the model
//             it is compared with
//       least: there was more that isn't known (it was stopped, or the service gave no numbers)

import { config } from "./config.js";
import { t } from "./i18n.js";
import { prices } from "./prices.js";

/** What the savings of a local model are measured by, unless the user says otherwise: a cheap one, so
 *  that they come out low. */
export const REFERENCES = [
  ["anthropic/claude-haiku-5-5", "Claude Haiku 5.5"],
  ["openai/gpt-5.6-luna", "GPT-5.6 Luna"],
  ["google/gemini-3.1-flash-lite", "Gemini 3.1 Flash Lite"],
  ["anthropic/claude-sonnet-5-6", "Claude Sonnet 5.6"],
];

/** Dollars for one request. `usage`: `{ input, output, cached, written, hour }`; `input`: all of it. */
export function dollarsOf(row, { input, output, cached, written, hour }) {
  let [fresh, out, read, write] = row;
  const all = input ?? 0;
  for (const [size, ...four] of row.slice(4)) if (all > size) [fresh, out, read, write] = four;
  // no price of its own: it costs what the rest does
  read ??= fresh;
  write ??= fresh;
  const r = Math.min(all, cached ?? 0);
  const w = Math.min(all - r, written ?? 0);
  // kept for an hour (Claude only): twice the price of the input
  const h = Math.min(w, hour ?? 0);
  return { usd: ((all - r - w) * fresh + r * read + (w - h) * write + h * 2 * fresh + (output ?? 0) * out) / 1e6, rate: [fresh, out, read, write] };
}

/** Whose machine the model runs on, as far as it can be told: "online", "own", or "" when it can't. A
 *  local address may hand everything on to a service: only Ollama says so. */
export function runsOn(by, place) {
  if (!place?.host) return "";
  if (place.cloud || place.reach === "public") return "online";
  if (!["loopback", "lan"].includes(place.reach)) return "";
  return by.service === "ollama" || config.settings.mine.includes(place.host) ? "own" : "";
}

/** The cost of one request, or null when nothing can be said. `before`: tokens of the same conversation
 *  that were sent already (a service would have had them in its cache); `part`: it broke off. */
export function costOf({ by, place, usage, before = 0, part = false }) {
  if (!config.settings.money) return null;
  const known = usage?.input != null || usage?.output != null;
  const where = runsOn(by, place);
  const least = part || !known ? { least: true } : {};
  if (where === "own") {
    const ref = config.settings.reference;
    const p = prices.named(ref);
    if (!known || !p) return null;
    const seen = Math.min(usage.input ?? 0, Math.max(usage.cached ?? 0, before));
    const { usd, rate } = dollarsOf(p.row, { input: usage.input, output: usage.output, cached: seen });
    return { saved: usd, rate, from: ref, date: p.date, ...least };
  }
  // OpenRouter says what it took; nobody else's word is taken for it
  if (where === "online" && place.host === "openrouter.ai" && usage?.cost >= 0) return { usd: usage.cost, from: "service", ...least };
  const p = prices.of(place?.host, by.model);
  if (!p || (where !== "online" && p.from !== "own")) return null;
  if (!known) return { usd: 0, from: p.from, ...least };
  const { usd, rate } = dollarsOf(p.row, usage);
  return { usd, rate, from: p.from, ...(p.date && { date: p.date }), ...least };
}

/** Costs together, or null when there are none. */
export function sumOf(costs) {
  const all = costs.filter(Boolean);
  if (!all.length) return null;
  const add = (k) => all.reduce((n, c) => n + (c[k] ?? 0), 0);
  return { ...(all.some((c) => c.usd !== undefined) && { usd: add("usd") }), ...(all.some((c) => c.saved !== undefined) && { saved: add("saved") }), ...(all.some((c) => c.least) && { least: true }) };
}

/** Enough digits to tell something, never "$0.00". */
export const dollars = (n) => (n >= 1 ? `$${n.toFixed(2)}` : `$${n.toFixed(3)}`);
const LITTLE = 0.0005;

/** `约 $0.012`, `约省 $0.003（估计）`; "" for none. */
export function costWords(c) {
  const out = [];
  if (c?.usd !== undefined) {
    if (c.least) out.push(c.usd < LITTLE ? t("花费没有报全") : t("至少 {money}", { money: dollars(c.usd) }));
    else out.push(c.usd < LITTLE ? t("不到 $0.001") : t("约 {money}", { money: dollars(c.usd) }));
  }
  if (c?.saved !== undefined) out.push(c.saved < LITTLE ? t("约省不到 $0.001（估计）") : t("约省 {money}（估计）", { money: dollars(c.saved) }));
  return out.join(" · ");
}

/** The name of what savings are measured by. */
export const referenceName = (id) => REFERENCES.find(([x]) => x === id)?.[1] ?? id;

/** Where a cost comes from, for who points at it. */
export function costReason(c) {
  if (c.saved !== undefined) return t("同样的 token 数，用 {model} 问大约要这么多；问过的部分按缓存价算。模型能力不一样，也没有算电费。", { model: referenceName(c.from) });
  if (c.from === "service") return t("服务自己报的。");
  if (c.from === "own") return t("按你填的价格算。");
  return t("按 {date} 的价目表算，以服务商的账单为准；有免费额度或套餐时实际会更少。", { date: c.date });
}

// ------------------------------------------------------------------ by month

const KEY = "spent";
const MONTHS = 24;
const monthOf = (at) => {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};

export const spending = {
  /** `{ "2026-12": { "<host> <model>": { usd?, saved?, asked, input, output, least? } } }` */
  months: {},

  async load() {
    this.months = (await sk.store.get(KEY).catch(() => null)) ?? {};
  },

  add({ by, place, usage, cost }, at = Date.now()) {
    if (!config.settings.money || !place?.host || !by.model) return;
    const month = (this.months[monthOf(at)] ??= {});
    const key = `${place.host} ${by.model}`;
    const e = Object.hasOwn(month, key) ? month[key] : (month[key] = { asked: 0, input: 0, output: 0 });
    e.asked++;
    e.input += usage?.input ?? 0;
    e.output += usage?.output ?? 0;
    for (const k of ["usd", "saved"]) if (cost?.[k] !== undefined) e[k] = (e[k] ?? 0) + cost[k];
    if (cost?.least) e.least = true;
    for (const m of Object.keys(this.months).sort().slice(0, -MONTHS)) delete this.months[m];
    void sk.store.set(KEY, this.months).catch(() => undefined);
  },

  /** `[{ host, model, … }]` of a month, the dearest first. */
  of: (month) => Object.entries(month ?? {}).map(([k, e]) => ({ host: k.slice(0, k.indexOf(" ")), model: k.slice(k.indexOf(" ") + 1), ...e })).sort((a, b) => (b.usd ?? 0) - (a.usd ?? 0) || (b.saved ?? 0) - (a.saved ?? 0) || b.input - a.input),
  now: () => monthOf(Date.now()),

  async clear() {
    this.months = {};
    await sk.store.delete(KEY);
  },
};
