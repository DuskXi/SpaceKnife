// What the user chose in the plugin (service, model, options) and what was learned about the models,
// kept in the plugin's store. Addresses and keys are not here: the program has them, and the plugin
// sees neither a key nor a way to change an address.

const EMPTY = { service: "", models: {}, options: {}, extra: "", askFirst: false };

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

  /** The options of a model: `{ context, think, temperature, keep }`, each "" or null when unset. */
  options(by = this.by) {
    return { context: 0, think: "", temperature: null, keep: "", ...this.settings.options[this.key(by)] };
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
