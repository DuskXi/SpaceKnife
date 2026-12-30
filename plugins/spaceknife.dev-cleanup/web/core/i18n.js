// The two languages of the page: Chinese as written in the source, English from en.js (a test checks
// that every text is there). `{name}` in a text is replaced; an English pair is for one and for several.

import { en } from "./en.js";

let english = false;
export const setLanguage = (tag) => (english = !/^zh\b/i.test(tag ?? ""));
const locale = () => (english ? "en" : "zh-CN");

export const count = (n) => n.toLocaleString(locale());
export function t(text, values = {}) {
  let out = english ? (en[text] ?? text) : text;
  if (Array.isArray(out)) out = out[values.n === 1 ? 0 : 1];
  return out.replace(/\{(\w+)\}/g, (all, k) => (k in values ? String(typeof values[k] === "number" ? count(values[k]) : values[k]) : all));
}

/** "1.5 GB", "48 GB", "1 GB" */
export function size(bytes) {
  let n = bytes;
  let unit = 0;
  while (n >= 1000 && unit < 4) (n /= 1024), unit++;
  return `${unit && n < 10 ? n.toFixed(1).replace(".0", "") : Math.round(n)} ${["B", "KB", "MB", "GB", "TB"][unit]}`;
}

const DAY = 86_400_000;
/** "3 个月前" */
export function ago(at, now = Date.now()) {
  const days = Math.max(0, Math.floor((now - at) / DAY));
  const [n, unit] = days < 45 ? [days, "day"] : days < 365 ? [Math.round(days / 30.4), "month"] : [Math.floor(days / 365), "year"];
  // (Chinese comes without the space after the number)
  return new Intl.RelativeTimeFormat(locale(), { numeric: n ? "always" : "auto" }).format(-n, unit).replace(/^(\d+)(?=[^\d\s])/, "$1 ");
}
export const date = (at) => new Date(at).toLocaleDateString(locale(), { dateStyle: "medium" });
