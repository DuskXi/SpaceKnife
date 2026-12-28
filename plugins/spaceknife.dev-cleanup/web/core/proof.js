// The proof of a kind (kinds.js) in words.

import { t } from "./i18n.js";

export function proofText(proof) {
  const list = (names) => names.join(t("、"));
  const parts = [];
  if (proof.beside) parts.push(t("旁边有 {names}", { names: list(proof.beside) }));
  if (proof.inside) parts.push(t("里面有 {names}", { names: list(proof.inside) }));
  return parts.join(t("，")) || t("只有这种文件夹叫这个名字");
}
