// What goes on while a question is answered, as numbers that move: how much the model has to read, how
// fast it writes, and what fills the context. Guessed (tokens.js) until the service says it, which is
// marked; never kept with the conversation but for what stands at the end.

import { wordsOfUser } from "./messages.js";
import { guess, weigh } from "./tokens.js";

/** The speed is that of the last so many milliseconds. */
const WINDOW = 3000;

/** What a request is made of, in guessed tokens: `{ system, tools, question, results: { tool: n }, model,
 *  summary }`. */
export function madeOf({ system, tools, messages, summary }, ratio = 1) {
  const out = { system: guess(system) * ratio, tools: guess(JSON.stringify(tools)) * ratio, question: 0, results: {}, model: 0, summary: 0 };
  for (const m of messages) {
    if (m.role === "tool") out.results[m.name] = (out.results[m.name] ?? 0) + guess(m.text) * ratio;
    else if (m.role === "user") {
      // (what the plugin itself says with a question is no word of the user's)
      const how = m.how ? guess(m.how) * ratio : 0;
      out.system += how;
      out.question += guess(wordsOfUser(m)) * ratio - how;
    } else out.model += m.parts.reduce((n, p) => n + (p.type === "call" ? guess(p.name + JSON.stringify(p.args)) + 8 : guess(p.text)), 0) * ratio;
  }
  if (summary) (out.summary = Math.min(out.question, guess(summary) * ratio)), (out.question -= out.summary);
  return out;
}

const total = (p) => p.system + p.tools + p.question + p.model + p.summary + Object.values(p.results).reduce((n, x) => n + x, 0);
const scaled = (p, f) => ({ ...Object.fromEntries(Object.entries(p).filter(([k]) => k !== "results").map(([k, v]) => [k, v * f])), results: Object.fromEntries(Object.entries(p.results).map(([k, v]) => [k, v * f])) });

export class Live {
  /** @param now a clock, in milliseconds */
  constructor(now = () => performance.now()) {
    this.now = now;
    this.phase = "asking"; // asking, reading, thinking, writing, calling (what to look up), looking
    this.since = now(); // when the phase began
    this.last = now(); // when something came last
    this.parts = null;
    this.limit = 0;
    this.reserve = 0;
    this.exact = false;
    this.wrote = 0; // of this step
    this.samples = [];
    this.ratio = 1;
    this.seen = [];
  }

  to(phase) {
    if (this.phase === phase) return;
    this.phase = phase;
    this.since = this.now();
  }

  /** A request goes out. */
  asks(parts, { limit, reserve, ratio }) {
    Object.assign(this, { parts, limit, reserve, ratio, exact: false, wrote: 0, samples: [], seen: [], reads: total(parts) });
    this.last = this.now();
    this.phase = "";
    this.to("reading");
  }

  /** Something of the answer came. */
  piece(answer) {
    const now = this.now();
    let n = 0;
    answer.parts.forEach((p, i) => {
      const text = p.text ?? "";
      const from = this.seen[i] ?? 0;
      if (text.length > from) n += weigh(text.slice(from));
      this.seen[i] = text.length;
    });
    // (arguments of a call come as a text that isn't in the answer yet)
    const typed = answer.typed ?? 0;
    n += Math.max(0, typed - (this.typed ?? 0)) / 3;
    this.typed = typed;
    // (Claude says at once how much it read)
    if (answer.usage?.input > 0 && !this.exact) this.reads = this.read(answer.usage.input);
    const kind = answer.parts.at(-1)?.type;
    if (kind) this.to(kind === "thinking" ? "thinking" : kind === "text" ? "writing" : "calling");
    if (!n) return;
    this.wrote += n * this.ratio;
    this.last = now;
    this.samples.push([now, this.wrote]);
    while (this.samples.length > 2 && now - this.samples[0][0] > WINDOW) this.samples.shift();
  }

  /** The service said how much it read: the parts are guessed, their sum isn't any more. */
  read(tokens) {
    this.parts = scaled(this.parts, tokens / Math.max(1, total(this.parts)));
    this.exact = true;
    return tokens;
  }

  /** The step is over; `usage`: what the service says of it. */
  stepped(usage) {
    if (usage?.input > 0) this.reads = this.read(usage.input);
    if (usage?.output > 0) this.wrote = usage.output;
    else this.exact = false;
    this.parts.model += this.wrote;
    this.wrote = 0;
    this.typed = 0;
    this.samples = [];
  }

  looks() {
    this.to("looking");
  }

  /** What was looked up goes along with the next request. */
  looked(name, text) {
    const n = guess(text) * this.ratio;
    this.parts.results[name] = (this.parts.results[name] ?? 0) + n;
    this.exact = false;
    this.last = this.now();
  }

  /** Tokens a second just now; null when there is nothing to say yet. */
  get speed() {
    const [a, b] = [this.samples[0], this.samples.at(-1)];
    if (!a || b[0] - a[0] < 300 || this.now() - b[0] > 1500) return null;
    return ((b[1] - a[1]) * 1000) / (b[0] - a[0]);
  }

  get seconds() {
    return (this.now() - this.since) / 1000;
  }
  /** How long nothing has come. */
  get silent() {
    return (this.now() - this.last) / 1000;
  }

  /** What fills the context now, as it is kept with the conversation too. */
  used() {
    if (!this.parts) return null;
    const parts = { ...this.parts, model: this.parts.model + this.wrote };
    return { tokens: Math.round(total(parts)), limit: this.limit, exact: this.exact && !this.wrote, parts: scaled(parts, 1), reserve: this.reserve };
  }
}
