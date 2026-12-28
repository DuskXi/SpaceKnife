// What the user chose in the plugin (service, model, options) and what was learned about the models,
// kept in the plugin's store. Addresses and keys are not here: the program has them, and the plugin
// sees neither a key nor a way to change an address.

// askFirst: whether the user is asked before the model puts something into the Delete basket. On unless
// they switch it off: a file's name can talk a model into it, and this is what stops it before it
// happens (docs/plugin-ai-chat.md, section 4)
//
// views: whether the model changes what the user sees in the window: "own" (when it helps), "asked"
// (when they ask for it) or "never"
//
// money: whether costs are worked out and shown; reference: what the savings of local models are measured
// by (money.js); prices: the user's own, "<host> <model>" → [input, output, cache read, cache write]
// for a million tokens; mine: local addresses (hosts) of which the user says the model runs there
const EMPTY = { service: "", models: {}, options: {}, extra: "", askFirst: true, views: "own", money: true, reference: "anthropic/claude-haiku-5-5", prices: {}, mine: [] };

export const config = {
  settings: structuredClone(EMPTY),
  /** per "service/model": ratio (tokens.js), quirks (openai.js), limit, tools; and `gpu` (ollama.js) */
  learned: {},

  async load() {
    this.settings = { ...structuredClone(EMPTY), ...(await sk.store.get("settings")) };
    this.learned = (await sk.store.get("learned")) ?? {};
  },

  async set(patch) {
    Object.assign(this.settings, patch);
    await sk.store.set("settings", this.settings);
  },

  /** The service and model in use: `{ service, model }`, "" where nothing is chosen. */
  get by() {
    const { service, models } = this.settings;
    return { service, model: models[service] ?? "" };
  },

  key: ({ service, model }) => `${service}/${model}`,

  /** The options of a model: `{ context, think, temperature, keep, charts }`, each "" or null when unset. */
  options(by = this.by) {
    return { context: 0, think: "", temperature: null, keep: "", charts: "", ...this.settings.options[this.key(by)] };
  },

  async setOptions(by, patch) {
    this.settings.options[this.key(by)] = { ...this.options(by), ...patch };
    await sk.store.set("settings", this.settings);
  },

  /** What was learned about a model; the object itself, to change and then `keepLearned`. */
  of(by) {
    return (this.learned[this.key(by)] ??= { ratio: 1, quirks: {} });
  },

  keepLearned() {
    return sk.store.set("learned", this.learned).catch(() => undefined);
  },
};
