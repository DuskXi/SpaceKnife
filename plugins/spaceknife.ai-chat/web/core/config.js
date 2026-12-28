// What the user chose in the plugin (service, model, options) and what was learned about the models,
// kept in the plugin's store. Addresses and keys are not here: the program has them, and the plugin
// sees neither a key nor a way to change an address.

// views: whether the model changes what the user sees in the window: "own" (when it helps), "asked"
// (when they ask for it) or "never"
//
// without: where the user is does not go along with questions, until they say so again (ui/composer.js)
//
// money: whether costs are worked out and shown; reference: what the savings of local models are measured
// by (money.js); prices: the user's own, "<host> <model>" → [input, output, cache read, cache write]
// for a million tokens; mine: local addresses (hosts) of which the user says the model runs there
const EMPTY = { service: "", models: {}, options: {}, extra: "", views: "own", without: false, money: true, reference: "anthropic/claude-haiku-5-5", prices: {}, mine: [] };

export const config = {
  settings: structuredClone(EMPTY),
  /** per "service/model": ratio (tokens.js), quirks (openai.js), limit, tools; and `gpu` (ollama.js) */
  learned: {},

  async load() {
    this.settings = { ...structuredClone(EMPTY), ...(await sk.store.get("settings")) };
    this.learned = (await sk.store.get("learned")) ?? {};
  },

  /** Hears of settings that could not be stored (main.js): they hold until the panel is closed. */
  failed: () => undefined,

  async set(patch, failed = this.failed) {
    Object.assign(this.settings, patch);
    await sk.store.set("settings", this.settings).catch(failed);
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
    this.unlearn(by);
    await sk.store.set("settings", this.settings).catch(this.failed);
  },

  /** What was learned about a model; the object itself, to change and then `keepLearned`. */
  of(by) {
    return (this.learned[this.key(by)] ??= { ratio: 1, quirks: {} });
  },

  /** What a model once refused may do with another value, or by now: it is tried again. */
  unlearn(by) {
    const x = this.learned[this.key(by)];
    if (!x) return;
    Object.assign(x, { quirks: {} });
    delete x.tools;
    delete x.limit;
    void this.keepLearned();
  },

  keepLearned() {
    return sk.store.set("learned", this.learned).catch(() => undefined);
  },
};
