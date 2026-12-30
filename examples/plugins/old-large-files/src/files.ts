// All that is asked of SpaceKnife. Nothing here touches the page.
// 向 SpaceKnife 问的都在这里，不碰页面。

import type { Context } from "@spaceknife/plugin";

export type OpenScan = NonNullable<Context["scan"]>;

export const LARGE = "100 MB";
export const MOST_ROWS = 20;

/** `>100 MB;m>1y`: over 100 MB, and (`;`) modified more than a year ago. It is what users type into
 *  SpaceKnife's filter box, so you can try it there first.
 *  >100 MB;m>1y 的意思是：超过 100 MB，并且（;）上次修改在一年以前。用户在 SpaceKnife 的过滤框里写的就是这个，
 *  可以先在那里试。 */
export const oldAndLarge = (age: string) => `>${LARGE};m>${age}`;

/** One question for all folders below. Asking folder by folder would take minutes on a real disk.
 *  一次问完下面所有的文件夹。真的硬盘上一个一个问，要等好几分钟。 */
export function findOldFiles(scan: OpenScan, age: string, signal: AbortSignal) {
  return sk.tools.call("find", { scan_id: scan.scan_id, path: scan.folder, query: oldAndLarge(age), limit: MOST_ROWS }, { signal });
}

/** A scan that is still running has only found a part: "nothing here" could be wrong.
 *  扫描还没完时只找到一部分，这时说「没有」可能是错的。 */
export async function isStillScanning(scan: OpenScan, signal: AbortSignal) {
  const { state } = await sk.tools.call("scan_status", { scan_id: scan.scan_id }, { signal });
  return state === "queued" || state === "scanning";
}

export async function mayReadScans(signal: AbortSignal) {
  try {
    await sk.tools.call("list_scans", {}, { signal });
    return true;
  } catch (error) {
    if (isDenied(error)) return false;
    throw error;
  }
}

export const isDenied = (error: unknown) => error instanceof sk.SkError && error.code === "PERMISSION_DENIED";
