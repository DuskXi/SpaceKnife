// What was found, in words, and names as they can be shown.

import { t } from "./i18n.js";

/** A name as it can be shown: what nobody sees, or turns the letters around it, written out (`\u{202e}`).
 *  Otherwise one folder can look like another. (The program's own list: `invisible` in
 *  crates/sk-core/src/plugins/manifest.rs.) */
export const visible = (name) =>
  name.replace(/[\p{Cc}\u{ad}\u{34f}\u{61c}\u{115f}\u{1160}\u{17b4}\u{17b5}\u{180b}-\u{180f}\u{200b}-\u{200f}\u{2028}-\u{202e}\u{2060}-\u{206f}\u{3164}\u{fe00}-\u{fe0f}\u{feff}\u{ffa0}\u{fff0}-\u{fffb}\u{e0000}-\u{e0fff}]/gu, (c) => `\\u{${c.codePointAt(0).toString(16)}}`);

const MOST = 5;
const list = (names) => names.slice(0, MOST).map(visible).join(t("、")) + (names.length > MOST ? "…" : "");

/** A reason or a note, as look.js gives it: a text, and names of files to put into it. */
export const reasonText = ([text, values = {}]) => t(text, Object.fromEntries(Object.entries(values).map(([k, v]) => [k, Array.isArray(v) ? list(v) : visible(v)])));

/** The proof of a kind (kinds.js). */
export function proofText(proof) {
  const parts = [];
  if (proof.beside) parts.push(t("旁边有 {names}", { names: list(proof.beside) }));
  if (proof.inside) parts.push(t("里面有 {names}", { names: list(proof.inside) }));
  return parts.join(t("，")) || t("按名字认的");
}
