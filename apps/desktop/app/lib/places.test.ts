// What the window says of drives, folders and files that are not (only) on this computer.

import { describe, expect, it } from "vitest";

import type { BasketItem, NodePlace } from "@/protocol/generated";

import { deleteNotes, itemMarks, shortNotes } from "./placeNotes";
import { byPlace, driveMark, isAway, nodeMarks, type PlaceKind, skippedMark } from "./places";

const place = (p: Partial<NodePlace> = {}): NodePlace => ({ drive: "local", service: "", server: "", synced: [], online_files: null, online_bytes: null, not_entered: null, ...p });
const synced = (service: string, relation: "inside" | "root" | "contains" = "inside", free_up = false) => ({ service, relation, free_up });
const NAS = "\\\\nas\\media";

describe("drives", () => {
  it("marks only drives that are not this computer's", () => {
    expect(driveMark({ place: "local", service: "" })).toBeNull();
    expect(driveMark({})).toBeNull(); // an older backend says nothing
    expect(driveMark(null)).toBeNull();
    expect(isAway({ place: "lan" })).toBe(true);
  });

  it("names the server of a network drive and the service of a cloud one", () => {
    const text = (p: PlaceKind, service: string, server = "") => driveMark({ place: p, service, remote_path: server })?.text;
    expect(text("lan", "SMB", NAS)).toBe("局域网 · \\\\nas\\media");
    expect(text("network", "NFS", "files.example.com:/x")).toBe("网络盘 · files.example.com:/x");
    expect(text("cloud", "Google Drive")).toBe("云盘 · Google Drive");
    expect(text("cloud", "rclone", "gdrive:Photos")).toBe("云盘 · rclone");
    expect(text("host", "")).toBe("宿主机共享");
    expect(text("other", "")).toBe("程序提供的盘");
    // each kind has an icon of its own: never by colour alone
    const icons = (["lan", "cloud", "other"] as const).map((p) => driveMark({ place: p })!.icon);
    expect(new Set(icons).size).toBe(3);
  });

  it("lists this computer's drives first, each group in its order", () => {
    const d = (id: string, p: PlaceKind) => ({ id, place: p });
    const got = byPlace([d("G", "cloud"), d("C", "local"), d("X", "other"), d("Z", "lan"), d("D", "local"), d("Y", "network")]);
    expect(got.map((x) => x.id).join("")).toBe("CDZYGX");
  });
});

describe("a node", () => {
  const texts = (p: Partial<NodePlace>, dir = true, known = null as { place: PlaceKind; service: string; remote_path: string } | null) => nodeMarks(place(p), { dir, known }).map((m) => m.text);

  it("says nothing of an ordinary one", () => {
    expect(nodeMarks(null, { dir: true })).toEqual([]);
    expect(texts({ online_files: 0, online_bytes: 0 })).toEqual([]);
  });

  it("says who keeps it in sync and what is only online", () => {
    expect(texts({ synced: [synced("OneDrive")] })).toEqual(["由 OneDrive 同步"]);
    expect(texts({ synced: [synced("OneDrive", "contains"), synced("", "contains")] })).toEqual(["里面有 OneDrive、云盘程序 同步的文件夹"]);
    expect(texts({ online_files: 1200, online_bytes: 3 * 2 ** 30 })).toEqual([expect.stringMatching(/^1,200 个文件在云端，3(\.0+)? GB 不占本机空间$/)]);
    expect(texts({ online_files: 1, online_bytes: 2 ** 30 }, false)).toEqual([expect.stringMatching(/^只在云端，1(\.0+)? GB 不占本机空间$/)]);
    expect(nodeMarks(place({ online_files: 1, online_bytes: 2 ** 30 }), { dir: false, alloc: 5 })[0]!.text).toContain("一部分在云端");
  });

  it("does not repeat the drive the window names already", () => {
    const nas = { drive: "lan" as const, service: "SMB", server: NAS };
    expect(texts(nas)).toEqual(["局域网 · \\\\nas\\media"]);
    expect(texts(nas, true, { place: "lan", service: "SMB", remote_path: NAS })).toEqual([]);
    expect(texts(nas, true, { place: "local", service: "", remote_path: "" })).toHaveLength(1);
  });

  it("says why a folder was not scanned", () => {
    expect(texts({ not_entered: "mount", drive: "lan", service: "NFS", server: "nas:/x" })).toEqual(["没有进去扫描：这里挂着局域网 · nas:/x"]);
    // some drive, nothing says that it isn't this computer's
    expect(texts({ not_entered: "mount" })).toEqual(["没有进去扫描：这里是另一个文件系统"]);
    expect(skippedMark(place({ not_entered: "mount" })).text).toBe("另一个盘");
    expect(skippedMark(place({ not_entered: "mount", drive: "cloud", service: "rclone" })).text).toBe("云盘 · rclone");
    expect(skippedMark(place({ not_entered: "online" })).text).toBe("只在云端");
    expect(texts({ not_entered: "online", synced: [synced("iCloud")] })).toEqual(["由 iCloud 同步", "只在云端，没有进去扫描"]);
  });
});

describe("deleting", () => {
  const item = (p: Partial<NodePlace> | null, o: Partial<BasketItem> = {}) => ({ alloc: 1000, files: 1, kind: "file" as const, place: p && place(p), ...o });
  const said = (items: ReturnType<typeof item>[]) => deleteNotes(items).map((n) => n.text);

  it("says nothing about ordinary items", () => {
    expect(said([item(null), item({})])).toEqual([]);
    expect(itemMarks(item(null))).toEqual([]);
  });

  it("says that folders hidden from the picture go too", () => {
    const [two, one] = [item(null, { kind: "dir" as never, hidden: 2 }), item({ synced: [synced("OneDrive")] }, { hidden: 1 })];
    expect(itemMarks(two)).toEqual([{ tone: "other", icon: "eyeOff", text: "里面有 2 个隐藏的文件夹，会一起删" }]);
    expect(itemMarks(one).map((m) => m.text)).toEqual(["里面有 1 个隐藏的文件夹，会一起删", "由 OneDrive 同步"]);
    expect(said([two, one, item(null, { hidden: 0 })])[0]).toBe("2 项里有你在画面中隐藏的文件夹：会一起删掉。");
  });

  it("says once what a synced item's deletion does, with 「释放空间」 only where it is known", () => {
    const one = [item({ synced: [synced("OneDrive", "inside", true)] }), item({ synced: [synced("OneDrive", "inside", true)] }), item({ synced: [synced("Dropbox")] }), item(null)];
    expect(said(one)).toEqual([
      "2 项由 OneDrive 同步：删除后，云端和其他设备上也会一起删掉。只想腾出本机空间，可以在 OneDrive 里选「释放空间」。",
      "1 项由 Dropbox 同步：删除后，云端和其他设备上也会一起删掉。",
    ]);
  });

  it("claims less about a folder that holds a whole synced one", () => {
    const [text] = said([item({ synced: [synced("OneDrive", "contains", true)] }, { kind: "dir" })]);
    expect(text).toContain("也可能一起删掉");
    expect(text).not.toContain("释放空间");
  });

  it("names the server a file is deleted on, and counts what frees nothing", () => {
    const nas = { drive: "lan" as const, service: "SMB", server: NAS };
    expect(said([item(nas), item(nas), item({ drive: "cloud", service: "Google Drive" })])).toEqual([
      "2 项在 \\\\nas\\media 上：删掉的是那台服务器上的文件，不是这台电脑上的。",
      "1 项在云盘上（Google Drive）：删掉的是云端的文件。",
    ]);
    const online = item({ synced: [synced("OneDrive")], online_files: 1, online_bytes: 500 }, { alloc: 0 });
    expect(said([online]).at(-1)).toBe("有 1 个文件的内容在云端：不在本机的部分，删了也不会腾出空间。");
    expect(itemMarks(online).map((m) => m.text)).toEqual(["由 OneDrive 同步", "只在云端，删了不会腾出本机空间"]);
    const some = item({ online_files: 3, online_bytes: 500 }, { kind: "dir", files: 9 });
    expect(itemMarks(some).map((m) => m.text)).toEqual(["其中 3 个文件在云端"]);
  });

  it("says it shortly in the drawer", () => {
    const nas = { drive: "lan" as const, service: "SMB", server: NAS };
    const got = shortNotes([item({ synced: [synced("OneDrive", "inside", true)], online_files: 2 }), item({ synced: [synced("Dropbox")] }), item(nas), item(null)]);
    expect(got.map((n) => n.text)).toEqual([
      "2 项由 OneDrive、Dropbox 同步：删除后，云端和其他设备上也会一起删掉。只想腾出本机空间，可以在 OneDrive 里选「释放空间」。",
      "有些项在 \\\\nas\\media 上，不在这台电脑里：删掉的是那边的文件。",
    ]);
    expect(shortNotes([item(null)])).toEqual([]);
  });

  it("makes no claim about a drive nobody knows the whereabouts of", () => {
    expect(said([item({ drive: "other" })])[0]).toContain("可能不在这台电脑里");
  });
});
