import { describe, expect, it } from "vitest";

import { DStat } from "@/visual/frame";

import { badgeOf, changeText, diffColor, growColors, isMoved, moveColor, moveColors, rowBadge, shrinkColors, type Tiers } from "./diff";

const GB = 1024 ** 3;
const TIERS: Tiers = [GB, 3 * GB, 8 * GB];

describe("what moved (UI-W6-44)", () => {
  it("has colours of its own, by size", () => {
    expect([0.5, 2, 5, 90].map((gb) => moveColor(gb * GB, TIERS))).toEqual([moveColors()[0], moveColors()[1], moveColors()[2], moveColors()[2]]);
    const others = new Set([...growColors(), ...shrinkColors()]);
    expect(moveColors().some((c) => others.has(c))).toBe(false);
    // neither end is a growth or a decrease
    expect(moveColor(-2 * GB, TIERS)).toBe(moveColor(2 * GB, TIERS));
    expect(diffColor(2 * GB, TIERS)).not.toBe(moveColor(2 * GB, TIERS));
  });

  it("marks both ends, and folders in which most of it only moved", () => {
    expect([0, 1, 2, 3, 4, 5, 6].map((d) => badgeOf(d))).toEqual([null, "new", "deleted", null, "away", "here", null]);
    expect([0, 1, 2, 3, 4, 5, 6].map((d) => isMoved(d))).toEqual([false, false, false, false, true, true, true]);
    expect([badgeOf(null), isMoved(undefined)]).toEqual([null, false]);
  });

  it("badges a folder that moved once, not everything in it", () => {
    // a folder that moved here, a file in it, a file that left it, a new file in it
    const dstat = Uint8Array.from([DStat.MOVED_IN, DStat.MOVED_IN, DStat.MOVED_OUT, DStat.NEW]);
    expect([0, 1, 2, 3].map((i) => rowBadge(dstat, i, i ? 0 : -1))).toEqual(["here", null, "away", "new"]);
    // new files in a new folder keep theirs
    expect(rowBadge(Uint8Array.from([DStat.NEW, DStat.NEW]), 1, 0)).toBe("new");
    expect(rowBadge(null, 0, -1)).toBeNull();
  });

  it("says how much moved about where nothing was gained or lost", () => {
    const signed = (n: number) => `±${n}`;
    const plain = (n: number) => `${n}`;
    expect(changeText(0, 700, DStat.MOSTLY_MOVED, signed, plain)).toBe("700");
    expect(changeText(-40, 700, DStat.MOSTLY_MOVED, signed, plain)).toBe("±-40");
    expect(changeText(0, 700, DStat.CHANGED, signed, plain)).toBe("±0");
  });
});
