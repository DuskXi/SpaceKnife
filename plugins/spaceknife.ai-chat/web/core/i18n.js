// The interface's two languages: Chinese as written in the source, English from en.js (tests check
// that every text is there). `{name}` in a text is replaced.

import { en } from "./en.js";

let english = false;
export const setLanguage = (tag) => (english = !/^zh\b/i.test(tag ?? ""));
export const isEnglish = () => english;

export function t(text, values) {
  const out = english ? (en[text] ?? text) : text;
  return values ? out.replace(/\{(\w+)\}/g, (all, k) => (k in values ? String(values[k]) : all)) : out;
}

export const count = (n) => Number(n).toLocaleString(english ? "en" : "zh-CN");
/** 12.3k, 1M: tokens. */
export const short = (n) => (n >= 999_500 ? `${(n / 1e6).toFixed(1).replace(/\.0$/, "")}M` : n < 1000 ? String(Math.round(n)) : n < 100_000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k` : `${Math.round(n / 1000)}k`);
/** How many bytes a KB has, KB a MB and so on: as the program counts in what its tools answer (sk-core,
 *  fmt.rs), 1000 on macOS, 1024 elsewhere. Everything here that reads or writes a size goes by it; only the program's
 *  filters always mean 1024. */
export const units = { base: /\bMacintosh\b/.test(globalThis.navigator?.userAgent ?? "") ? 1000 : 1024 };
/** As the program writes sizes, so that a chart says the same as the text beside it. */
export const size = (bytes) => {
  let n = bytes;
  let u = 0;
  while (n >= units.base && u < 4) (n /= units.base), u++;
  return `${u ? n.toFixed(n >= 100 ? 0 : 1) : Math.round(n)} ${["B", "KB", "MB", "GB", "TB"][u]}`;
};
