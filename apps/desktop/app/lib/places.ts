// What is not (only) on this computer, in words (docs/places.md): network and cloud drives, folders
// a cloud service keeps in sync, files whose contents are only online. One icon, one tone and one
// text for each, wherever it shows: the start page, the tabs, the pictures' hover card, the details,
// 「本机磁盘」, the delete basket. Always with the text or a tooltip: never by colour alone.

import type { NodePlace, SyncedBy, VolumeInfo } from "@/protocol/generated";
import { fmtInt, fmtSize } from "@/lib/format";
import { byLang, t } from "@/lib/i18n";
import type { IconName } from "@/lib/icons";

export type PlaceKind = VolumeInfo["place"];
/** The colour of a mark (design tokens color.place.*): servers, cloud, a drive of unknown whereabouts. */
export type PlaceTone = "net" | "cloud" | "other";

export interface PlaceMark {
  tone: PlaceTone;
  icon: IconName;
  text: string;
  /** more, in a tooltip */
  title?: string;
}

const TONE: Record<PlaceKind, PlaceTone | null> = { local: null, lan: "net", network: "net", host: "net", cloud: "cloud", other: "other" };
export const PLACE_ICON: Record<PlaceTone, IconName> = { net: "networkDrive", cloud: "cloud", other: "virtualDrive" };

/** Drives in the order the start page lists them: this computer's, then servers, cloud, the rest. */
const ORDER: Record<PlaceKind, number> = { local: 0, lan: 1, network: 1, host: 1, cloud: 2, other: 3 };

/** Where a drive is; the parts of VolumeInfo, SnapshotInfo and BasketVolume that say so. */
export interface DrivePlace {
  place?: PlaceKind;
  service?: string;
  /** the server path (VolumeInfo calls it remote_path) */
  server?: string;
  remote_path?: string;
}

export const placeTone = (kind: PlaceKind | undefined): PlaceTone | null => TONE[kind ?? "local"] ?? null;

/** Whether a drive is not one of this computer's own. */
export const isAway = (d: DrivePlace | null | undefined): boolean => placeTone(d?.place) !== null;

export function kindLabel(kind: PlaceKind): string {
  switch (kind) {
    case "lan":
      return t("局域网");
    case "network":
      return t("网络盘");
    case "host":
      return t("宿主机共享");
    case "cloud":
      return t("云盘");
    case "other":
      return t("程序提供的盘");
    default:
      return t("本机");
  }
}

/** What stands behind it: the server for a network drive, the service for a cloud one. */
const behind = (d: DrivePlace): string => {
  const server = d.server || d.remote_path || "";
  return d.place === "cloud" ? d.service || server : server || d.service || "";
};

/** The mark of a drive that is not this computer's; null for one that is. */
export function driveMark(d: DrivePlace | null | undefined): PlaceMark | null {
  const tone = placeTone(d?.place);
  if (!d || !tone) return null;
  const kind = kindLabel(d.place!);
  const more = behind(d);
  const server = d.server || d.remote_path || "";
  const about: Record<PlaceTone, string> = {
    net: d.place === "host" ? t("虚拟机的宿主机共享进来的文件夹") : t("数据在别的电脑上，不在这台电脑里"),
    cloud: t("数据在云端，不在这台电脑里"),
    other: t("由别的程序提供，不是这台电脑的物理盘；数据可能在网上"),
  };
  const lines = [about[tone], [d.service, server].filter(Boolean).join(" · ")].filter(Boolean);
  return { tone, icon: PLACE_ICON[tone], text: more ? `${kind} · ${more}` : kind, title: lines.join("\n") };
}

/** Drives, this computer's first, each group in the order it came in. */
export const byPlace = <T extends DrivePlace>(drives: readonly T[]): T[] =>
  drives
    .map((d, i) => ({ d, i }))
    .sort((a, b) => ORDER[a.d.place ?? "local"] - ORDER[b.d.place ?? "local"] || a.i - b.i)
    .map((x) => x.d);

/** A service's name; what to call one that has none to show. */
export const serviceName = (s: string): string => s || t("云盘程序");

/** Who keeps it in sync, then in one mark whose folders are in it. */
export function syncedMarks(synced: readonly SyncedBy[]): PlaceMark[] {
  const cloud = (text: string): PlaceMark => ({ tone: "cloud", icon: "cloud", text });
  const inside = synced.filter((s) => s.relation === "contains").map((s) => serviceName(s.service));
  const out = synced.filter((s) => s.relation !== "contains").map((s) => cloud(t("由 {service} 同步", { service: serviceName(s.service) })));
  if (inside.length) out.push(cloud(t("里面有 {service} 同步的文件夹", { service: inside.join(byLang("、", ", ")) })));
  return out;
}

/** The mark of a folder a service keeps in sync (a scan's root: ScanRootInfo.synced_by). */
export const syncedMark = (service: string): PlaceMark => ({
  tone: "cloud",
  icon: "cloud",
  text: t("由 {service} 同步", { service: serviceName(service) }),
  title: t("这里的文件和云端、其他设备保持一致：在这里删掉，那边也会删掉"),
});

/** Where a scan's root is, when it is not (only) on this computer: its drive, or who keeps the
 * scanned folder in sync (the tab, the crumbs, the status bar). */
export const rootMark = (root: { volume?: DrivePlace | null; synced_by?: string } | null | undefined): PlaceMark | null =>
  driveMark(root?.volume) ?? (root?.synced_by ? syncedMark(root.synced_by) : null);

/** What a folder the scan did not go into is, for a list of them: 「局域网 · \\nas\media」, 「只在云端」. */
export function skippedMark(p: NodePlace): PlaceMark {
  if (p.not_entered === "online") return { tone: "cloud", icon: "cloud", text: t("只在云端"), title: t("进去就会把它下载到这台电脑上") };
  return driveMark({ place: p.drive, service: p.service, server: p.server }) ?? { tone: "other", icon: "drive", text: t("另一个盘") };
}

/** What to say of a node: why it was not scanned, the drive it is on, who keeps it in sync, what is
 * only online. `alloc`: the space a file takes here (some of it is downloaded). `known`: the drive the window already names (the scan's own), not said again. */
export function nodeMarks(p: NodePlace | null | undefined, o: { dir: boolean; alloc?: number; known?: DrivePlace | null }): PlaceMark[] {
  if (!p) return [];
  const out: PlaceMark[] = [];
  const drive = driveMark({ place: p.drive, service: p.service, server: p.server });
  if (p.not_entered === "mount") {
    if (drive) out.push({ ...drive, text: t("没有进去扫描：这里挂着{drive}", { drive: drive.text }) });
    else out.push({ tone: "other", icon: "drive", text: t("没有进去扫描：这里是另一个文件系统"), title: t("要看里面的内容，单独扫描它") });
    return out;
  }
  if (drive && driveMark(o.known)?.text !== drive.text) out.push(drive);
  out.push(...syncedMarks(p.synced));
  if (p.not_entered === "online") {
    out.push({ tone: "cloud", icon: "cloud", text: t("只在云端，没有进去扫描"), title: t("进去就会把它下载到这台电脑上") });
    return out;
  }
  const files = p.online_files ?? 0;
  const bytes = p.online_bytes ?? 0;
  if (files > 0) {
    const size = fmtSize(bytes);
    const text = o.dir ? t("{n} 个文件在云端，{size} 不占本机空间", { n: fmtInt(files), size }) : o.alloc ? t("一部分在云端，{size} 不占本机空间", { size }) : t("只在云端，{size} 不占本机空间", { size });
    out.push({ tone: "cloud", icon: "cloud", text });
  }
  return out;
}
