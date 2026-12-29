// How many tokens a text has, roughly: there is no tokenizer here, and every model has its own. The
// numbers a service gives with its answers correct the guess for that model (`learn`).

/** Letters and digits come about 4 to a token, paths and JSON 3, Chinese and the like 1. */
export const guess = (text) => Math.ceil(weigh(text));
/** The same, not rounded: for a text that comes in pieces. */
export function weigh(text) {
  let wide = 0;
  let plain = 0;
  let marks = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c > 0x2e7f) wide++;
    else if ((c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 32) plain++;
    else marks++;
  }
  return wide * 0.9 + plain / 4 + marks / 1.6;
}

/** The guess corrected by what was seen (`ratio`: counted by the service / guessed here). */
export const tokens = (text, ratio = 1) => Math.ceil(guess(text) * ratio);

/** A better `ratio` after an answer: `counted` tokens for what was guessed as `guessed`. */
export function learn(ratio, guessed, counted) {
  if (!(guessed > 200) || !(counted > 0)) return ratio;
  const seen = counted / guessed;
  // far off: the service counts something else (only what wasn't cached, say)
  if (seen < 0.4 || seen > 2.5) return ratio;
  return ratio === 1 ? seen : ratio * 0.5 + seen * 0.5;
}

/** More than any model reads or writes in one request. */
const MOST = 1e9;

/** What a service reported, as far as it is numbers of tokens: anything else counts as not reported. It
 *  is shown, added up and kept, so a text or a negative number must not get that far. */
export function sane(usage) {
  if (!usage) return usage;
  const n = (v) => (Number.isInteger(v) && v >= 0 && v <= MOST ? v : null);
  const f = (v, most) => (typeof v === "number" && v >= 0 && v <= most ? v : null);
  const out = { input: n(usage.input), output: n(usage.output), cached: n(usage.cached), written: n(usage.written), hour: n(usage.hour), speed: f(usage.speed, 1e6), load: f(usage.load, 1e9) };
  // (how long it read and wrote, up to a day)
  for (const k of ["readMs", "writeMs"]) if (f(usage[k], 86_400_000) !== null) out[k] = usage[k];
  const cost = f(usage.cost, 10_000);
  return cost === null ? out : { ...out, cost };
}
