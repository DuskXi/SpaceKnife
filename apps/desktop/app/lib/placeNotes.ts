// What deleting the basket's items means beyond this computer's disk: a synced file goes online and on
// the user's other devices too, one on a server goes there, one that is only online frees nothing
// here. And that folders the user hid from the picture go with it. Facts, each said once; what to do
// is the user's to decide. Pure and on its own, so that every
// place that asks about a deletion (the drawer, the confirmation, a plugin's request) says the same.

import type { BasketItem, NodePlace } from "@/protocol/generated";
import { fmtInt } from "@/lib/format";
import { byLang, t } from "@/lib/i18n";
import { driveMark, kindLabel, PLACE_ICON, type PlaceMark, serviceName, syncedMarks } from "@/lib/places";

type Item = Pick<BasketItem, "alloc" | "files" | "kind" | "place"> & Partial<Pick<BasketItem, "hidden">>;

/** Of an item with `n` folders in it that the user hid: the picture doesn't show that they go too. */
export const hiddenMark = (n: number): PlaceMark => ({ tone: "other", icon: "eyeOff", text: t("里面有 {n} 个隐藏的文件夹，会一起删", { n: fmtInt(n) }) });

/** The marks of one item in a list: short, the note below the list says what they mean. */
export function itemMarks(it: Item): PlaceMark[] {
  const p = it.place;
  const out: PlaceMark[] = [];
  if (it.hidden) out.push(hiddenMark(it.hidden));
  if (!p) return out;
  const drive = driveMark({ place: p.drive, service: p.service, server: p.server });
  if (drive) out.push(drive);
  out.push(...syncedMarks(p.synced));
  const online = p.online_files ?? 0;
  if (online > 0) {
    const all = it.alloc === 0 && online >= Math.max(1, it.files);
    out.push({ tone: "cloud", icon: "cloud", text: all ? t("只在云端，删了不会腾出本机空间") : t("其中 {n} 个文件在云端", { n: fmtInt(online) }) });
  }
  return out;
}

/** What to say once about all of them, in the order it matters. Empty for ordinary items. */
export function deleteNotes(items: readonly Item[]): PlaceMark[] {
  const places = items.map((i) => i.place).filter((p): p is NodePlace => !!p);
  const synced = new Map<string, { n: number; freeUp: boolean }>();
  const holding = new Map<string, number>();
  const drives = new Map<string, { place: NodePlace; n: number }>();
  let online = 0;
  for (const p of places) {
    for (const s of p.synced) {
      const name = serviceName(s.service);
      if (s.relation === "contains") holding.set(name, (holding.get(name) ?? 0) + 1);
      else {
        const was = synced.get(name) ?? { n: 0, freeUp: false };
        synced.set(name, { n: was.n + 1, freeUp: was.freeUp || s.free_up });
      }
    }
    if (p.drive !== "local") {
      const key = `${p.drive} ${p.server} ${p.service}`;
      const was = drives.get(key);
      drives.set(key, { place: p, n: (was?.n ?? 0) + 1 });
    }
    online += p.online_files ?? 0;
  }
  const out: PlaceMark[] = [];
  const hidden = items.filter((i) => i.hidden).length;
  if (hidden) out.push({ tone: "other", icon: "eyeOff", text: t("{n} 项里有你在画面中隐藏的文件夹：会一起删掉。", { n: fmtInt(hidden) }) });
  const cloud = (text: string) => out.push({ tone: "cloud", icon: "cloud", text });
  const stop = byLang("", " ");
  for (const [service, { n, freeUp }] of synced) {
    const said = t("{n} 项由 {service} 同步：删除后，云端和其他设备上也会一起删掉。", { n: fmtInt(n), service });
    cloud(freeUp ? `${said}${stop}${t("只想腾出本机空间，可以在 {service} 里选「释放空间」。", { service })}` : said);
  }
  for (const [service, n] of holding) cloud(t("{n} 项里有 {service} 的整个同步文件夹：删除后，云端和其他设备上的文件也可能一起删掉。", { n: fmtInt(n), service }));
  for (const { place: p, n } of drives.values()) {
    const args = { n: fmtInt(n), where: p.server || p.service || kindLabel(p.drive) };
    if (p.drive === "cloud") cloud(t("{n} 项在云盘上（{where}）：删掉的是云端的文件。", args));
    else if (p.drive === "host") out.push({ tone: "net", icon: PLACE_ICON.net, text: t("{n} 项在宿主机共享的文件夹里（{where}）：删掉的是宿主机上的文件。", args) });
    else if (p.drive === "other") out.push({ tone: "other", icon: PLACE_ICON.other, text: t("{n} 项在别的程序提供的盘上（{where}）：文件可能不在这台电脑里。", args) });
    else out.push({ tone: "net", icon: PLACE_ICON.net, text: t("{n} 项在 {where} 上：删掉的是那台服务器上的文件，不是这台电脑上的。", args) });
  }
  if (online > 0) cloud(t("有 {n} 个文件的内容在云端：不在本机的部分，删了也不会腾出空间。", { n: fmtInt(online) }));
  return out;
}

/** The same in a line or two, for the drawer: its rows say the rest. The confirmation has it all. */
export function shortNotes(items: readonly Item[]): PlaceMark[] {
  const out: PlaceMark[] = [];
  const services = new Set<string>();
  const freeUp = new Set<string>();
  const servers = new Set<string>();
  let n = 0;
  for (const p of items.map((i) => i.place)) {
    const synced = p?.synced.filter((s) => s.relation !== "contains") ?? [];
    if (synced.length) n++;
    for (const s of synced) {
      services.add(serviceName(s.service));
      if (s.free_up) freeUp.add(s.service);
    }
    if (p && p.drive !== "local" && p.drive !== "other") servers.add(p.server || p.service || kindLabel(p.drive));
  }
  const list = (s: Set<string>) => [...s].join(byLang("、", ", "));
  if (n) {
    const said = t("{n} 项由 {service} 同步：删除后，云端和其他设备上也会一起删掉。", { n: fmtInt(n), service: list(services) });
    const tip = freeUp.size ? `${byLang("", " ")}${t("只想腾出本机空间，可以在 {service} 里选「释放空间」。", { service: list(freeUp) })}` : "";
    out.push({ tone: "cloud", icon: "cloud", text: said + tip });
  }
  if (servers.size) out.push({ tone: "net", icon: PLACE_ICON.net, text: t("有些项在 {where} 上，不在这台电脑里：删掉的是那边的文件。", { where: list(servers) }) });
  return out;
}
