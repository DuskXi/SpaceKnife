import type { Item } from "@spaceknife/plugin";

const folder = (name: string, gb: number): Item => ({ name, path: `S:\\${name}`, kind: "dir", files: 12, folders: 1, size_on_disk: gb * 2 ** 30, size_on_disk_text: `${gb}.0 GB`, logical_size: gb * 2 ** 30 });

export const videos = folder("Videos", 300);
export const photos = folder("Photos", 120);
export const elsewhere = { scan_id: "scan-1", folder: "S:\\Photos", selected: [], filter: "", filter_syntax: "skf" };
