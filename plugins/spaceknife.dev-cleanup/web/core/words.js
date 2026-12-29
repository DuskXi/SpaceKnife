// What was found, in words, and names as they can be shown.

import { t } from "./i18n.js";

/** A name as it can be shown: what nobody sees, or turns the letters around it, written out (`\u{202e}`).
 *  Otherwise one folder can look like another. (The program's own list: `invisible` in
 *  crates/sk-core/src/plugins/manifest.rs.) */
export const visible = (name) =>
  name.replace(/[\p{Cc}\u{ad}\u{34f}\u{61c}\u{115f}\u{1160}\u{17b4}\u{17b5}\u{180b}-\u{180f}\u{200b}-\u{200f}\u{2028}-\u{202e}\u{2060}-\u{206f}\u{3164}\u{fe00}-\u{fe0f}\u{feff}\u{ffa0}\u{fff0}-\u{fffb}\u{e0000}-\u{e0fff}]/gu, (c) => `\\u{${c.codePointAt(0).toString(16)}}`);

const MOST = 5;
/** What the tools call a cloud service whose name they don't know. */
const NAMELESS = "a cloud service";
const list = (names) => names.slice(0, MOST).map((n) => (n === NAMELESS ? t("云盘程序") : visible(n))).join(t("、")) + (names.length > MOST ? "…" : "");

/** A reason or a note, as look.js gives it: a text, and names of files to put into it. */
export const reasonText = ([text, values = {}]) => t(text, Object.fromEntries(Object.entries(values).map(([k, v]) => [k, Array.isArray(v) ? list(v) : visible(v)])));

/** Why the dates of a project may be wrong (look.js, `blind`); null: they aren't. */
export const datesText = (p) => (p.blind ? t({ cut: "东西太多，日期没有查全", failed: "日期没有查全，可以重新查一次" }[p.missing] ?? "有读不到的文件夹，不一定准") : null);

/** The proof of a kind (kinds.js). */
export function proofText(proof) {
  const parts = [];
  if (proof.beside) parts.push(t("旁边有 {names}", { names: list(proof.beside) }));
  if (proof.inside) parts.push(t("里面有 {names}", { names: list(proof.inside) }));
  return parts.join(t("，")) || t("按名字认的");
}

/** Where something is that isn't only on this computer (look.js, `placeOf`), in a word and in a sentence
 *  that says what deleting it does; null: only here, or nothing is known. */
export function placeText(place) {
  const known = place?.sync.filter((s) => s !== NAMELESS) ?? [];
  const service = known.map(visible).join(t("、"));
  if (place?.sync.length && !service) return [t("由云盘程序同步"), t("由云盘程序同步：在这里删掉，云端和你的其他设备上也会删。")];
  if (service) return [t("由 {service} 同步", { service }), t("由 {service} 同步：在这里删掉，云端和你的其他设备上也会删。", { service })];
  const texts = {
    lan: ["网络盘", "在网络盘上：删掉的是那台服务器上的文件。"],
    network: ["网络盘", "在网络盘上：删掉的是那台服务器上的文件。"],
    cloud: ["云盘", "在云盘上：在这里删掉，就是从云端删掉。"],
    host: ["宿主机共享", "在虚拟机的宿主机共享的文件夹里：删掉的是那台电脑上的文件。"],
  }[place?.drive];
  return texts ? texts.map((x) => t(x)) : null;
}
