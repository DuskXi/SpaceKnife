// What a folder looks like by what is in it, and its space by what it is for (docs/composition.md):
// the colours of the materials and purposes, which are the classes' they belong to.

import type { FolderLook, LookPart } from "@/protocol/generated";

import type { ClassTree } from "./classTree";
import { fmtInt } from "./format";
import { byLang, t } from "./i18n";

/** The file class a material or a purpose is coloured like, and which of its class's hues (0–4). */
const COLOR: Readonly<Record<string, readonly [string, number]>> = {
  model_weights: ["data", 0],
  training_checkpoints: ["data", 1],
  training_logs: ["data", 4],
  data_files: ["data", 2],
  scientific_data: ["data", 3],
  astronomy_images: ["image", 4],
  raw_photos: ["image", 1],
  pictures: ["image", 0],
  video: ["video", 0],
  video_projects: ["video", 2],
  audio: ["audio", 0],
  audio_projects: ["audio", 1],
  design_files: ["image", 2],
  models_3d: ["image", 3],
  source_code: ["code", 0],
  version_history: ["code", 3],
  build_output: ["code", 1],
  code_packages: ["code", 2],
  programs: ["exec", 0],
  installers: ["exec", 1],
  game_assets: ["game", 0],
  game_images: ["game", 1],
  virtual_disks: ["archive", 1],
  disk_images: ["archive", 2],
  archives: ["archive", 0],
  backups: ["archive", 4],
  databases: ["data", 3],
  logs: ["exec", 3],
  crash_dumps: ["exec", 4],
  documents: ["doc", 0],
  ebooks: ["doc", 1],
  text_and_settings: ["doc", 2],
  fonts: ["other", 1],
  mail: ["doc", 3],
  map_data: ["data", 4],
  medical_images: ["image", 4],
  genome_data: ["data", 4],
  // purposes
  models_and_training: ["data", 0],
  data: ["data", 2],
  photos_and_pictures: ["image", 0],
  astronomy: ["image", 4],
  design_and_3d: ["image", 2],
  code: ["code", 0],
  build_and_packages: ["code", 1],
  games: ["game", 0],
  virtual_machines: ["archive", 1],
  software: ["exec", 0],
  archives_and_installers: ["archive", 0],
  chat: ["doc", 4],
  caches: ["exec", 2],
  logs_and_temporary: ["exec", 3],
  system: ["exec", 1],
};

/** Colour of a material or purpose; `family`: a class's five hues. A word that isn't known here is a
 * kind of the class tree, or in no class. */
export function lookColor(word: string, family: (classId: string) => readonly string[], tree: ClassTree | null = null): string {
  const [id, slot] = COLOR[word] ?? [tree && word.includes("/") ? word.slice(0, word.indexOf("/")) : "other", 0];
  return family(id)[slot]!;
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
