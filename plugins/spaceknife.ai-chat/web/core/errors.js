// What can go wrong with a model service, in kinds the interface has words for (ui/problems.js).
// `detail` is what the service said itself, shown as its words.

export class Problem extends Error {
  /** @param {string} kind @param {string} [detail] @param {object} [more] status, wait (seconds), limit (tokens) */
  constructor(kind, detail = "", more = {}) {
    super(detail || kind);
    this.name = "Problem";
    this.kind = kind;
    this.detail = detail;
    Object.assign(this, more);
  }
}

/** What an error's answer says: `{error: {message}}`, `{error: "…"}`, `[{error: …}]`, `{message}` or a text. */
export function wordsOf(text) {
  let v;
  try {
    v = JSON.parse(text);
  } catch {
    // a web page is no message
    return /^\s*</.test(text) ? "" : text.trim().slice(0, 500);
  }
  if (Array.isArray(v)) v = v[0];
  const e = v?.error ?? v;
  const words = typeof e === "string" ? e : (e?.message ?? v?.message ?? v?.detail ?? "");
  return (typeof words === "string" ? words : JSON.stringify(words)).trim().slice(0, 500);
}

/** The service's own code or type of an error, lower case. */
function codeOf(text) {
  try {
    let v = JSON.parse(text);
    if (Array.isArray(v)) v = v[0];
    const e = v?.error ?? v;
    return [e?.code, e?.type, e?.status, e?.metadata?.error_type, e?.details?.error_code].filter((x) => typeof x === "string").join(" ").toLowerCase();
  } catch {
    return "";
  }
}

const TOO_LONG = /context[_ ](length|window|size)|maximum context|too many tokens|prompt (is )?too long|input (length|is too long)|exceeds? the (available )?context|longer than the context|reduce the length/i;
const NO_TOOLS = /(does not|doesn't|not|no endpoints found that) support(ed)?( for)? (the )?(tools?|tool use|tool calling|function call(ing|s)?)\b|tools? (is|are|use is|calling is) not (supported|enabled)|--enable-auto-tool-choice|--jinja/i;
const NO_MONEY = /enforced_spend_limit|insufficient[_ ](quota|balance|credits?)|credit balance|exceeded your current quota|billing|payment|spend[_ ]limit|credit_balance_exhausted|upgrade (your|to)|subscription/i;
const NO_MEMORY = /requires more (system )?memory|out of memory|not enough (gpu |system )?memory|cuda out|failed to allocate|unable to allocate/i;

/** The problem behind an answer that isn't a success. `retryAfter`: that header. */
export function problemOf(status, text, retryAfter = null) {
  const said = wordsOf(text);
  const all = `${said} ${codeOf(text)}`;
  const seconds = Number(retryAfter);
  const more = { status, wait: retryAfter && Number.isFinite(seconds) ? seconds : null };
  const is = (kind, extra) => new Problem(kind, said, { ...more, ...extra });
  if (status >= 300 && status < 400) return is("redirect");
  if (NO_TOOLS.test(all)) return is("no_tools");
  if (TOO_LONG.test(all) && [400, 413, 422, 500].includes(status)) {
    const n = /(?:context (?:length|window|size)(?: is| of)?|maximum(?: of)?|limit(?: of| is)?)\D{0,12}(\d{4,8})/i.exec(said);
    return is("too_long", { limit: n ? Number(n[1]) : null });
  }
  if (NO_MEMORY.test(all)) return is("memory");
  // (Ollama's own words for what runs the model)
  if (/timed out waiting for .*runner/i.test(all)) return is("timeout");
  if (/runner process (has terminated|(is )?no longer running)|runner terminated/i.test(all)) return is("crashed");
  // Gemini calls its limits per minute a quota too, and says when to come back
  const soon = /retry in ([\d.]+) ?s/i.exec(said);
  if (status === 429 && soon) return is("rate", { wait: more.wait ?? Math.ceil(Number(soon[1])) });
  if (status === 401 || /api[_ ]key[_ ](invalid|not valid)|invalid[_ ]api[_ ]key|incorrect api key/i.test(all)) return is("key");
  if (status === 402 || (NO_MONEY.test(all) && [400, 403, 429].includes(status))) return is("money");
  if (status === 403) return is("forbidden");
  if (status === 404) return is(/model/i.test(all) ? "model" : "address");
  if (status === 405) return is("address");
  if (status === 413) return is("too_long", { limit: null });
  if (status === 429) return is("rate");
  if (status === 503 || status === 529) return is("busy");
  if (status >= 500) return is("server");
  return is("refused");
}

/** What `sk.net.fetch` failed with, as a problem; anything else stays what it is. */
export function netProblem(e) {
  if (e instanceof Problem || e?.name === "AbortError") return e;
  const kind = {
    PERMISSION_DENIED: "permission",
    NOT_CONFIGURED: "address_missing",
    NET_REFUSED: "net_refused",
    NET_TIMEOUT: "timeout",
    NET_FAILED: "unreachable",
    NET_TOO_LARGE: "too_large",
    BUSY: "too_many",
  }[e?.code];
  return kind ? new Problem(kind, e.message) : e;
}
