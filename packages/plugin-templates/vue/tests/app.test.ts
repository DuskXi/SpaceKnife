import { standIn } from "@spaceknife/plugin/testing";
import { mount } from "@vue/test-utils";
import { expect, test, vi } from "vitest";
import App from "../src/App.vue";
import { elsewhere, photos, videos } from "./items";

test("lists what is largest, and shows it in the picture", async () => {
  const user = standIn({ answers: { list_children: { items: [videos, photos], total: 2 } } });
  const page = mount(App);
  await vi.waitFor(() => expect(page.text()).toContain("Photos"));
  await page.findAll("button")[0].trigger("click");
  expect(user.happened).toContainEqual({ reveal: { scan_id: "scan-1", path: videos.path } });
});

test("goes along when the user goes to another folder", async () => {
  const user = standIn({ answers: { list_children: ({ path }) => ({ items: path === elsewhere.folder ? [] : [videos], total: 1 }) } });
  const page = mount(App);
  await vi.waitFor(() => expect(page.text()).toContain("Videos"));
  user.change({ scan: elsewhere });
  await vi.waitFor(() => expect(page.text()).toBe("There is nothing in this folder."));
});

test("says what is missing, in the user's language", async () => {
  standIn({ scan: null, language: "zh-CN" });
  const page = mount(App);
  await vi.waitFor(() => expect(page.text()).toContain("先打开一次扫描"));
});
