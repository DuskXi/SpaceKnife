// A class tree for tests: the built-in classes' groups with some of their kinds, as classes.tree
// sends it (docs/class-tree-and-places.md, appendix 1); the names are made from the ids.

import { ClassTree } from "@/lib/classTree";
import type { ClassTree as WireTree } from "@/protocol/generated";

const TREE: Record<string, Record<string, string>> = {
  video: { film: "mp4 mkv", broadcast: "camera disc", "game-video": "game-video", rest: "rest" },
  image: { picture: "jpeg png", raw: "canon nikon", design: "photoshop vector", textures: "texture hdr", rest: "rest" },
  audio: { sound: "mp3 aac-opus", scores: "score game-audio", rest: "rest" },
  archive: { compressed: "zip 7z-rar", image: "disc system-image", vm: "disk memory", rest: "rest" },
  exec: { program: "exe library", installer: "windows mobile", script: "shell powershell", records: "log dump", "by-folder": "in-video in-image" },
  doc: { office: "pdf word", ebook: "ebook", text: "txt markup", mail: "mailbox message", rest: "rest" },
  game: { packs: "packs", program: "program", media: "video picture" },
  code: { source: "rust python typescript csharp cpp go java", build: "native symbols build-folder", packages: "package-file installed", vcs: "vcs", "in-project": "media data" },
  data: { model: "weights checkpoint", files: "records columns", database: "sqlite server", scientific: "astronomy science", "by-folder": "in-video in-image" },
  other: { resources: "font packed", config: "config", temp: "backup temporary", unrecognised: "no-extension unknown" },
};
const nameOf = (id: string) => id[0]!.toUpperCase() + id.slice(1);

export function wireTree(version = 1): WireTree {
  const w: WireTree = { version, tops: [], mids: [], details: [] };
  for (const [top, mids] of Object.entries(TREE)) {
    const t = w.tops.push({ id: top, name: nameOf(top), up: 0 }) - 1;
    for (const [mid, kinds] of Object.entries(mids)) {
      const m = w.mids.push({ id: `${top}/${mid}`, name: nameOf(mid), up: t }) - 1;
      for (const kind of kinds.split(" ")) w.details.push({ id: `${top}/${kind}`, name: nameOf(kind), up: m });
    }
  }
  return w;
}
export const testTree = (version = 1): ClassTree => new ClassTree(wireTree(version));
