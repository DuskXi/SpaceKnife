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
/** As the program writes sizes (sk-core, fmt.rs), so that a chart says the same as the text beside it. */
export const size = (bytes) => {
  let n = bytes;
  let u = 0;
  while (n >= 1024 && u < 4) (n /= 1024), u++;
  return `${u ? n.toFixed(n >= 100 ? 0 : 1) : Math.round(n)} ${["B", "KB", "MB", "GB", "TB"][u]}`;
};
