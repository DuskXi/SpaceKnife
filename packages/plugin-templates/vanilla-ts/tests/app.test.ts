import { standIn } from "@spaceknife/plugin/testing";
import { expect, test, vi } from "vitest";
import { show } from "../src/app";
import { elsewhere, photos, videos } from "./items";

function page() {
  const root = document.createElement("main");
  show(root);
  return root;
}

test("lists what is largest, and shows it in the picture", async () => {
  const user = standIn({ answers: { list_children: { items: [videos, photos], total: 2 } } });
  const root = page();
  await vi.waitFor(() => expect(root.textContent).toContain("Photos"));
  root.querySelector("button")!.click();
  expect(user.happened).toContainEqual({ reveal: { scan_id: "scan-1", path: videos.path } });
});

test("goes along when the user goes to another folder", async () => {
  const user = standIn({ answers: { list_children: ({ path }) => ({ items: path === elsewhere.folder ? [] : [videos], total: 1 }) } });
  const root = page();
  await vi.waitFor(() => expect(root.textContent).toContain("Videos"));
  user.change({ scan: elsewhere });
  await vi.waitFor(() => expect(root.textContent).toBe("There is nothing in this folder."));
});

test("says what is missing, in the user's language", async () => {
  standIn({ scan: null, language: "zh-CN" });
  const root = page();
  await vi.waitFor(() => expect(root.textContent).toContain("先打开一次扫描"));
});
