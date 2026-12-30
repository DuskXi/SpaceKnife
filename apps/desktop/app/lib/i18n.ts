// Interface languages (M7.5): Simplified Chinese (the source text) and English.
//
// The Chinese text in the code is the message id, gettext style: t("开始扫描") returns it as is in
// Chinese and looks it up in the English catalog otherwise. The catalog is the JSON files under
// locales/en/ (one per area, merged): {"中文原文": "English"}. Placeholders are {name} and stay
// the same in both languages: t("已导出 {n} 项", { n: 3 }). Chinese has one form for any number; the
// English entry gives two where it needs them, «#» standing for the number:
// "Exported {n|# item|# items}".
//
// The language comes from the backend's settings (state.language: 「界面语言」 resolved, 跟随系统
// included); until it answers, the browser's. The language is a Vue ref: every render that called
// t() renders again when it changes (the store's `lang` mirrors it for code that watches state).

import { shallowRef } from "vue";

export type Lang = "zh-CN" | "en";

const files = import.meta.glob<Record<string, string>>("../locales/en/*.json", { eager: true, import: "default" });
const EN: Record<string, string> = Object.assign({}, ...Object.keys(files).sort().map((k) => files[k]));

function guess(): Lang {
  const tag = typeof navigator !== "undefined" ? navigator.language : "zh-CN";
  return tag.toLowerCase().startsWith("zh") ? "zh-CN" : "en";
}

const current = shallowRef<Lang>(guess());

export const getLang = (): Lang => current.value;

export function setLang(value: Lang): void {
  current.value = value === "en" ? "en" : "zh-CN";
}

/** The text in the current language, placeholders filled in. */
export function t(zh: string, fields?: Record<string, string | number>): string {
  const text = current.value === "en" ? (EN[zh] ?? zh) : zh;
  if (!fields) return text;
  return fillParts(text, fields)
    .map((p) => p.text)
    .join("");
}

/** A text of t() (asked for without fields) with its placeholders filled in, in pieces: the
 *  `value` ones are the fields', for a template that styles them. A placeholder with no field
 *  stays as it is. */
export function fillParts(text: string, fields: Record<string, string | number>): { text: string; value: boolean }[] {
  const out: { text: string; value: boolean }[] = [];
  const add = (piece: string, value: boolean) => {
    if (piece) out.push({ text: piece, value });
  };
  let from = 0;
  for (const m of text.matchAll(/\{(\w+)(?:\|([^{}|]*)\|([^{}|]*))?\}/g)) {
    const [whole, name, one, more] = m;
    if (!(name! in fields)) continue;
    add(text.slice(from, m.index), false);
    from = m.index + whole.length;
    const value = String(fields[name!]);
    // {n|# item|# items}: the words around the number go with it
    const words = one === undefined || more === undefined ? "#" : value === "1" ? one : more;
    words.split("#").forEach((word, i) => {
      if (i) add(value, true);
      add(word, false);
    });
  }
  add(text.slice(from), false);
  return out;
}

/** Pick per language when the two texts differ in structure, not just words. */
export const byLang = <T,>(zh: T, en: T): T => (current.value === "en" ? en : zh);

/** For tests and the checker: the merged English catalog. */
export const englishCatalog = (): Readonly<Record<string, string>> => EN;
