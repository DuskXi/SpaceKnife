import type { Context, Item } from "@spaceknife/plugin";

export type Scan = NonNullable<Context["scan"]>;

/** The largest things in the folder that the user is looking at. One call, however many there are:
 *  to ask about many folders at once there is `survey`. */
export async function largest(scan: Scan, signal: AbortSignal): Promise<Item[]> {
  const { items } = await sk.tools.call("list_children", { scan_id: scan.scan_id, path: scan.folder, limit: 20 }, { signal });
  return items;
}

/** How large it is beside the largest: 0 to 1. */
export const share = (item: Item, all: Item[]) => item.size_on_disk / Math.max(1, all[0].size_on_disk);

/** What to tell the user when it didn't work. `message` is for you, `code` is what to go by. */
export function problem(error: unknown): "denied" | "failed" {
  console.error(error);
  return error instanceof sk.SkError && error.code === "PERMISSION_DENIED" ? "denied" : "failed";
}
