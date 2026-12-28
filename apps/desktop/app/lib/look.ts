// What a folder looks like by what is in it, and its space by what it is for (docs/composition.md):
// the colours of the materials and purposes, which are the ones their files have in the picture.

import type { FolderLook, LookPart } from "@/protocol/generated";

import type { PictureColors } from "./classShades";
import { type ClassTree, NONE } from "./classTree";
import { fmtInt } from "./format";
import { byLang, t } from "./i18n";

/** What the class tree calls a material or a purpose: ids of its groups and kinds, the first the one
 * it mostly is. */
const NODES: Readonly<Record<string, readonly string[]>> = {
  model_weights: ["data/weights"],
  training_checkpoints: ["data/checkpoint"],
  training_logs: ["data/metrics"],
  data_files: ["data/files"],
  scientific_data: ["data/science"],
  astronomy_images: ["data/astronomy"],
  raw_photos: ["image/raw"],
  pictures: ["image/picture", "image/textures", "image/vector"],
  video: ["video/film", "video/broadcast", "video/game-video"],
  video_projects: ["other/project"],
  audio: ["audio/sound", "audio/scores"],
  audio_projects: ["other/project", "audio/score"],
  design_files: ["image/design"],
  models_3d: ["other/model3d"],
  source_code: ["code/source", "exec/script"],
  version_history: ["code/vcs"],
  build_output: ["code/build"],
  code_packages: ["code/packages", "exec/java-browser"],
  programs: ["exec/program"],
  installers: ["exec/installer"],
  game_assets: ["other/packed", "game/packs"],
  game_images: ["other/rom"],
  virtual_disks: ["archive/vm"],
  disk_images: ["archive/image"],
  archives: ["archive/compressed"],
  backups: ["other/backup"],
  databases: ["data/database"],
  logs: ["exec/log"],
  crash_dumps: ["exec/dump"],
  documents: ["doc/office"],
  ebooks: ["doc/ebook"],
  text_and_settings: ["doc/text", "other/config", "exec/ini"],
  fonts: ["other/font"],
  mail: ["doc/mail"],
  temporary_files: ["other/temporary"],
  // by where they lie, for files that nothing else is known of
  app_data: ["exec/by-folder"],
  system_data: ["exec/by-folder"],
  game_data: ["game/packs", "game/program"],
  unknown_extension: ["other/unknown"],
  no_extension: ["other/no-extension"],
  // purposes
  models_and_training: ["data/model", "data/metrics"],
  data: ["data/files", "data/science"],
  photos_and_pictures: ["image/picture", "image/raw"],
  astronomy: ["data/astronomy"],
  design_and_3d: ["image/design", "other/model3d"],
  code: ["code/source"],
  build_and_packages: ["code/build", "code/packages"],
  games: ["game/packs", "game/program", "game/media"],
  virtual_machines: ["archive/vm"],
  software: ["exec/program", "exec/by-folder"],
  archives_and_installers: ["archive/compressed", "archive/image", "exec/installer"],
  logs_and_temporary: ["exec/records", "other/temp"],
  other: ["other/unrecognised", "other/resources"],
};
/** What no class stands for: a hue of the class it is nearest to. */
const NO_NODE: Readonly<Record<string, readonly [string, number]>> = {
  map_data: ["data", 4],
  medical_images: ["image", 4],
  genome_data: ["data", 4],
  chat: ["doc", 4],
  chat_data: ["doc", 4],
  cache_data: ["exec", 2],
  caches: ["exec", 2],
  system: ["exec", 1],
};

/** How much of a folder is in each kind (the class tree's nodes of level 3). */
export type Inside = ReadonlyMap<number, number>;
/** From a summary's totals. */
export function insideOf(tree: ClassTree | null, levels: { version: number; details: readonly { index: number; bytes: number }[] } | null | undefined): Inside {
  const out = new Map<number, number>();
  if (tree && levels?.version === tree.version) for (const d of levels.details) out.set(tree.node(3, d.index), d.bytes);
  return out;
}

/** The kinds that hold what a folder took over from another class: 「项目里的其他文件」 its data, a
 * game's its videos. */
function takenOver(tree: ClassTree, node: number, from: string): boolean {
  const [top, own] = tree.at(node)!.id.split("/") as [string, string];
  if (top === from) return false;
  const media = { video: "video", image: "picture", audio: "sound" }[from];
  const names = top === "game" ? [media ?? (from === "exec" || from === "code" ? "program" : "packs")] : [`in-${from}`, media ? "media" : from === "data" ? "data" : "rest", "rest"];
  return names.includes(own);
}

/** The node of the class tree that a material or a purpose is in a folder: what its files are there.
 * Mostly its own; where a folder decides about its files (a project, a game: the class page and the
 * picture have them there) the kind these are in. NONE: the tree has nothing like it. */
export function nodeOfLook(word: string, bytes: number, tree: ClassTree, inside: Inside): number {
  const find = (id: string) => (tree.index(id, 3) !== NONE ? tree.index(id, 3) : tree.index(id, 2));
  const own = (word.includes("/") ? [word] : (NODES[word] ?? [])).map(find).filter((n) => n !== NONE);
  if (!own.length) return NONE;
  const largest = (f: (n: number) => boolean) => {
    const list = [...inside].filter(([n, b]) => b > 0 && f(n)).sort((a, b) => b[1] - a[1] || a[0] - b[0]);
    return { node: list[0]?.[0] ?? NONE, sum: list.reduce((a, [, b]) => a + b, 0) };
  };
  const mine = largest((n) => own.some((o) => n === o || tree.at(n)!.parent === o));
  if (mine.sum >= bytes / 2) return mine.node;
  const from = tree.at(tree.up(own[0]!, 1))!.id;
  const there = largest((n) => takenOver(tree, n, from));
  return there.sum >= bytes / 2 ? there.node : mine.node !== NONE ? mine.node : own[0]!;
}

/** Its colour: the one that has in the picture. */
export function lookColor(word: string, bytes: number, colors: Pick<PictureColors, "tree" | "plain" | "hex" | "hues">, inside: Inside): string {
  const node = colors.tree ? nodeOfLook(word, bytes, colors.tree, inside) : NONE;
  if (node !== NONE) return colors.hex(node);
  const [id, slot] = NO_NODE[word] ?? [NODES[word]?.[0]?.split("/")[0] ?? "other", 0];
  return colors.hues(id)[colors.plain ? 0 : slot]!;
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
