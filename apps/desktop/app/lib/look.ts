// What a folder looks like by what is in it, and its space by what it is for (docs/composition.md):
// the words and colours of the materials and purposes. The colours are the ones their files have in the
// picture: the backend says what most of these files are in the class tree there (`detail`).

import type { FolderLook, LookPart } from "@/protocol/generated";

import type { PictureColors } from "./classShades";
import { NONE } from "./classTree";
import { fmtInt } from "./format";
import { byLang, t } from "./i18n";

type Colors = Pick<PictureColors, "tree" | "plain" | "hex" | "hues">;

const nodeOf = (detail: number | null, version: number, tree: Colors["tree"]): number => (detail !== null && tree?.version === version ? tree.node(3, detail) : NONE);

/** The colour of a part: what most of its files have in the picture. `version`: the class tree the
 * answer goes by; with another one here (the classes were just changed) it waits as 「其他」. */
export function lookColor(detail: number | null, version: number, colors: Colors): string {
  const node = nodeOf(detail, version, colors.tree);
  return node !== NONE ? colors.hex(node) : colors.hues("other")[0]!;
}

/** The colours of a list of purposes, the largest first. Several can be the same kind of file (caches,
 * programs and the system are all of 「程序/系统」): the later ones take another hue of that class, so
 * that the bar tells them apart. At 「粗」 a class has one colour. */
export function purposeColors(groups: readonly { detail: number | null }[], version: number, colors: Colors): string[] {
  const used = new Set<string>();
  return groups.map((g) => {
    const node = nodeOf(g.detail, version, colors.tree);
    let color = lookColor(g.detail, version, colors);
    if (used.has(color) && !colors.plain && node !== NONE) color = colors.hues(colors.tree!.at(colors.tree!.up(node, 1))!.id).find((h) => !used.has(h)) ?? color;
    used.add(color);
    return color;
  });
}

/** The parts that are shown on their own, and the rest of the folder as one. */
export function partsShown(look: FolderLook, most: number): { parts: LookPart[]; rest: { share: number; bytes: number } | null } {
  const parts = look.parts.slice(0, most);
  const share = 1 - parts.reduce((a, p) => a + p.share, 0);
  return { parts, rest: share > 0.005 ? { share, bytes: Math.max(0, look.bytes - parts.reduce((a, p) => a + p.bytes, 0)) } : null };
}

/** 「看起来是模型训练，有 4 个」; for a mix just that it is one: the parts are listed beside it. */
export function lookTitle(look: FolderLook): string {
  if (look.sure === null) return look.name;
  return look.count > 1 ? t("看起来是{what}，有 {n} 个", { what: look.name, n: fmtInt(look.count) }) : t("看起来是{what}", { what: look.name });
}

/** 「训练检查点 82% · 数据文件 11%」 */
export const partsLine = (look: FolderLook, most = 2): string => look.parts.slice(0, most).map((p) => `${p.name} ${Math.round(p.share * 100)}%`).join(byLang(" · ", " · "));
