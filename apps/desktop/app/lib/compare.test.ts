import { describe, expect, it } from "vitest";

import type { CompareSourcesResult, ItemMove, MoveItem } from "@/protocol/generated";
import { NOW } from "@/state/compare";

import { directionLabel, DIRECTIONS, endLabel, fmtSpan, moveEvidence, moveOrigin, moveSince, moveTitle, otherEnd, sideName, stamp, tailPath, timeline } from "./compare";

const iso = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min).toISOString();

describe("compare helpers", () => {
  it("names the directions", () => {
    expect(DIRECTIONS.map(directionLabel)).toEqual(["全部", "增长", "减少", "移动"]);
  });

  it("says a span in its two largest units", () => {
    expect(fmtSpan(6 * 86400 + 12 * 3600 + 59)).toBe("6 天 12 小时");
    expect(fmtSpan(2 * 86400)).toBe("2 天");
    expect(fmtSpan(-(3 * 3600 + 20 * 60))).toBe("3 小时 20 分钟");
    expect(fmtSpan(3600)).toBe("1 小时");
    // never less than a minute
    expect(fmtSpan(5)).toBe("1 分钟");
  });

  it("labels the ends", () => {
    const at = iso(2025, 3, 4, 9, 5);
    const sources = { now: null, snapshots: [{ path: "C:\\snaps\\a.sksnap", created_at: at, bytes_alloc: 1 }] } as unknown as CompareSourcesResult;
    expect(stamp(at)).toBe("2025-03-04 09:05");
    expect(endLabel(NOW, sources)).toBe("现在");
    expect(endLabel("C:\\snaps\\a.sksnap", sources)).toBe("2025-03-04 09:05 快照");
    // a file the list does not know: its name
    expect(endLabel("D:/other/b.sksnap", sources)).toBe("b.sksnap");
    expect(sideName({ kind: "now" } as never)).toBe("现在");
  });

  it("lays the snapshots out on a time line and labels the ends first", () => {
    const sources = {
      now: { created_at: iso(2025, 1, 11), bytes_alloc: 1 },
      snapshots: [
        { path: "a", created_at: iso(2025, 1, 1), bytes_alloc: 1 },
        { path: "b", created_at: iso(2025, 1, 1, 12), bytes_alloc: 1 },
        { path: "c", created_at: iso(2025, 1, 6), bytes_alloc: 1 },
      ],
    } as unknown as CompareSourcesResult;
    const line = timeline(sources, "b", NOW);
    expect(line.points.map((p) => p.spec)).toEqual(["a", "b", "c", NOW]);
    expect(line.pos(iso(2025, 1, 1))).toBe(0);
    expect(line.pos(iso(2025, 1, 6))).toBe(50);
    expect(line.lo).toBe(5);
    expect(line.hi).toBe(100);
    // the label of the base is longer: 15 % beside it is too near, between two others it isn't
    const near = timeline({ ...sources, snapshots: [...sources.snapshots, { path: "d", created_at: iso(2025, 1, 3), bytes_alloc: 1 }, { path: "e", created_at: iso(2025, 1, 4, 12), bytes_alloc: 1 }] } as CompareSourcesResult, "b", NOW);
    expect([...near.labelled].sort()).toEqual(["b", "e", "c", NOW].sort());
    // a is 5 % from the base b: unlabelled; the base keeps its label
    expect([...line.labelled].sort()).toEqual(["b", "c", NOW].sort());
  });

  it("has no span without both ends", () => {
    const line = timeline(null, "x", "y");
    expect(line.points).toEqual([]);
    expect(line.hi - line.lo).toBe(0);
  });
});

describe("what moved, in words", () => {
  const end = (node: number, path: string) => ({ node, path, label: path.split("\\").pop()! });
  const move = (m: Partial<MoveItem> = {}): MoveItem => ({
    from: end(4, "C:\\Users\\lenny\\Downloads\\project"),
    to: end(9, "C:\\Users\\lenny\\Code\\2025\\project"),
    kind: "folder",
    renamed: false,
    base: 100,
    target: 120,
    files: 50,
    of: 51,
    known: 49,
    changed: 0,
    grown: 0,
    evidence: "file_id",
    on_disk: true,
    ...m,
  });

  it("names the item where it is, and where it came from", () => {
    expect(moveTitle(move())).toBe("project");
    expect(moveOrigin(move())).toBe("从 …\\lenny\\Downloads 搬来");
    const renamed = move({ kind: "file", renamed: true, from: end(4, "C:\\d\\film.part"), to: end(9, "C:\\d\\film.mkv") });
    expect([moveTitle(renamed), moveOrigin(renamed)]).toEqual(["film.mkv", "原来叫 film.part"]);
    const some = move({ kind: "files", files: 1200 });
    expect(moveTitle(some)).toBe("project 里的 1,200 个文件");
    expect(moveOrigin(some)).toBe("搬到了 …\\2025\\project");
  });

  it("says what tells, and never 100 % of not quite all", () => {
    expect(moveEvidence(move())).toBe("按文件编号认出 · 对上 96%（49 / 51 个文件）");
    expect(moveEvidence(move({ known: 9999, of: 10_000 }))).toContain("对上 99%");
    expect(moveEvidence(move({ kind: "file", evidence: "name_size_time" }))).toBe("按名称、大小和修改时间认出");
    expect(moveSince(move())).toBeNull();
    expect(moveSince(move({ changed: 3, grown: 2048 }))).toBe("搬走以后又改了 3 个文件，+2.0 KB");
  });

  it("leads from one end to the other", () => {
    const at = (way: ItemMove["way"], other: ItemMove["other"], part_of = move()): ItemMove => ({ way, other, part_of });
    expect(otherEnd(at("out", move().to))).toBe("搬到了 …\\Code\\2025\\project");
    expect(otherEnd(at("in", move().from))).toBe("从 …\\lenny\\Downloads\\project 搬来");
    // a file that went along: both its paths end alike, so what its folder did
    const file = end(12, "C:\\Users\\lenny\\Code\\2025\\project\\src\\a.txt");
    expect(otherEnd(at("out", file))).toBe("随文件夹 project 搬到了 …\\lenny\\Code\\2025");
    expect(otherEnd(at("in", { ...file, node: 3 }))).toBe("随文件夹 project 从 C:\\Users\\lenny\\Downloads 搬来");
    // its folder was renamed, not the file
    const folder = move({ renamed: true, from: end(4, "C:\\d\\old"), to: end(9, "C:\\d\\new") });
    expect(otherEnd(at("out", end(12, "C:\\d\\new\\a.txt"), folder))).toBe("随文件夹 old 改名为 new");
    expect(otherEnd(at("in", end(3, "C:\\d\\old\\a.txt"), folder))).toBe("随文件夹 new，原来叫 old");
    const renamed = move({ kind: "file", renamed: true, from: end(4, "C:\\d\\a.txt"), to: end(9, "C:\\d\\b.txt") });
    expect(otherEnd(at("out", renamed.to, renamed))).toBe("改名为 b.txt");
    expect(otherEnd(at("in", renamed.from, renamed))).toBe("原来叫 a.txt");
  });

  it("shortens paths of either system", () => {
    expect(tailPath("/home/lenny/a/b")).toBe("…/a/b");
    expect(tailPath("C:\\a\\b")).toBe("C:\\a\\b");
  });
});
