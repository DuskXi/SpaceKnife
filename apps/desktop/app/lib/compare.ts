// The pure helpers of compare mode (shell/Compare in the Electron renderer): the direction choices,
// time spans, the labels of the two ends and the snapshot timeline.

import type { ChangeItem, CompareSide, CompareSourcesResult, ItemMove, MoveItem } from "@/protocol/generated";
import { fmtDelta, fmtInt, fmtSize } from "@/lib/format";
import { t } from "@/lib/i18n";
import type { IconName } from "@/lib/icons";
import { NOW } from "@/state/compare";

/** How many of the largest growths and shrinks the side panel lists. */
export const LIST_LIMIT = 12;

export const KIND_ICON: Record<ChangeItem["kind"], IconName> = { file: "file", dir: "folder", link: "file", other: "file", group: "layers" };

export const DIRECTIONS = ["all", "grow", "shrink", "moved"] as const;
export type Direction = (typeof DIRECTIONS)[number];
export const directionLabel = (d: Direction): string => ({ all: t("全部"), grow: t("增长"), shrink: t("减少"), moved: t("移动") })[d];

const pad = (n: number) => String(n).padStart(2, "0");
/** 「2025-03-04 09:05」 in local time. */
export function stamp(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
/** 「03-04」 in local time. */
export const day = (iso: string) => {
  const d = new Date(iso);
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

/** "6 天 12 小时", "3 小时 20 分钟", "8 分钟" (UI-W6-24). */
export function fmtSpan(seconds: number): string {
  const s = Math.abs(seconds);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d) return h ? t("{d} 天 {h} 小时", { d, h }) : t("{d} 天", { d });
  if (h) return m ? t("{h} 小时 {m} 分钟", { h, m }) : t("{h} 小时", { h });
  return t("{m} 分钟", { m: Math.max(1, m) });
}

/** The label of one end in the picker and the timeline. */
export function endLabel(spec: string, sources: CompareSourcesResult | null): string {
  if (spec === NOW) return t("现在");
  const snap = sources?.snapshots.find((s) => s.path === spec);
  return snap ? t("{time} 快照", { time: stamp(snap.created_at) }) : (spec.split(/[\\/]/).pop() ?? spec);
}

export const sideName = (side: CompareSide) => (side.kind === "now" ? t("现在") : stamp(side.created_at));

// ------------------------------------------------------------------ what moved (UI-W6-44…48)

const partsOf = (path: string) => path.split(/[\\/]/).filter(Boolean);
const sepOf = (path: string) => (path.includes("\\") ? "\\" : "/");
/** The last `n` parts of a path, 「…」 for what is left out. */
export function tailPath(path: string, n = 2): string {
  const sep = sepOf(path);
  const parts = path.split(sep);
  return parts.length > n + 1 ? `…${sep}${parts.slice(-n).join(sep)}` : path;
}
/** The folder something is in. */
export function folderPath(path: string): string {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return cut > 0 ? path.slice(0, cut) : path;
}
const nameOf = (path: string) => partsOf(path).pop() ?? path;

export const MOVE_ICON: Record<MoveItem["kind"], IconName> = { file: "file", folder: "folder", files: "layers" };

/** What a move is called in the list: the item where it is now, or how many files of a folder. */
export const moveTitle = (m: MoveItem): string => (m.kind === "files" ? t("{name} 里的 {n} 个文件", { name: m.from.label, n: fmtInt(m.files) }) : m.to.label);
/** Where it came from: its old name, or the folder it was in. */
export function moveOrigin(m: MoveItem): string {
  if (m.kind === "files") return t("搬到了 {path}", { path: tailPath(m.to.path) });
  if (m.renamed) return t("原来叫 {name}", { name: nameOf(m.from.path) });
  return t("从 {path} 搬来", { path: tailPath(folderPath(m.from.path)) });
}

/** How it was recognised, and how sure that is. */
export function moveEvidence(m: MoveItem): string {
  const by = m.evidence === "file_id" ? t("按文件编号认出") : t("按名称、大小和修改时间认出");
  if (m.kind !== "folder") return by;
  // never 「100%」 of not quite all
  const pct = m.known >= m.of ? 100 : Math.floor((m.known / Math.max(1, m.of)) * 100);
  return `${by} · ${t("对上 {pct}%（{known} / {of} 个文件）", { pct, known: fmtInt(m.known), of: fmtInt(m.of) })}`;
}

/** What was done to it since, null when nothing was. */
export const moveSince = (m: MoveItem): string | null => (m.changed > 0 ? t("搬走以后又改了 {n} 个文件，{delta}", { n: fmtInt(m.changed), delta: fmtDelta(m.grown) }) : null);

/** Where an item that moved is, or was. One that went along with its folder: what the folder did,
 * the item's own two paths differ only there. */
export function otherEnd(m: ItemMove): string {
  const whole = m.part_of;
  const out = m.way === "out";
  const along = whole.kind === "folder" && whole.from.node !== m.other.node && whole.to.node !== m.other.node;
  const other = along ? whole[out ? "to" : "from"] : m.other;
  const name = nameOf(other.path);
  if (whole.renamed && whole.kind !== "files") {
    if (along) return out ? t("随文件夹 {folder} 改名为 {name}", { folder: whole.from.label, name }) : t("随文件夹 {folder}，原来叫 {name}", { folder: whole.to.label, name });
    return out ? t("改名为 {name}", { name }) : t("原来叫 {name}", { name });
  }
  if (along) {
    const path = tailPath(folderPath(other.path), 3);
    return out ? t("随文件夹 {folder} 搬到了 {path}", { folder: whole.from.label, path }) : t("随文件夹 {folder} 从 {path} 搬来", { folder: whole.to.label, path });
  }
  const path = tailPath(m.other.path, 3);
  return out ? t("搬到了 {path}", { path }) : t("从 {path} 搬来", { path });
}

/** How much moved into something and out of it, null when nothing did. */
export function movedInOut(into: number, out: number): string | null {
  const parts = [into > 0 && t("搬进来 {size}", { size: fmtSize(into) }), out > 0 && t("搬出去 {size}", { size: fmtSize(out) })].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

export interface TimelinePoint {
  spec: string;
  at: string;
}

/** 快照时间轴 (UI-W6-33…35): the points in time order, their position in percent, the span between
 * base and target, and which points are labelled (labels of points closer than 12 % to a shown one
 * are left out; base and target first). */
export function timeline(sources: CompareSourcesResult | null, base: string, target: string, nowIso = new Date().toISOString()) {
  const snaps = sources?.snapshots ?? [];
  const nowAt = sources?.now?.created_at ?? nowIso;
  const points: TimelinePoint[] = [...snaps.map((s) => ({ spec: s.path, at: s.created_at })), ...(sources?.now ? [{ spec: NOW, at: nowAt }] : [])].sort((a, b) => a.at.localeCompare(b.at));
  const t0 = points.length ? Date.parse(points[0]!.at) : 0;
  const t1 = points.length ? Date.parse(points[points.length - 1]!.at) : 1;
  const pos = (at: string) => (t1 > t0 ? ((Date.parse(at) - t0) / (t1 - t0)) * 100 : 100);
  const at = (spec: string) => points.find((p) => p.spec === spec)?.at;
  const a = at(base);
  const b = at(target);
  const lo = a && b ? Math.min(pos(a), pos(b)) : 0;
  const hi = a && b ? Math.max(pos(a), pos(b)) : 0;
  const labelled = new Set<string>();
  const order = [...points].sort((p, q) => Number(q.spec === base || q.spec === target) - Number(p.spec === base || p.spec === target));
  // the base's label has a word more, and at the end of the line it lies further in
  const room = (spec: string) => (spec === base ? 28 : 12);
  for (const p of order) if ([...labelled].every((l) => Math.abs(pos(at(l)!) - pos(p.at)) >= (room(l) + room(p.spec)) / 2)) labelled.add(p.spec);
  return { points, pos, lo, hi, labelled };
}
