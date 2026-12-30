// The real page with a stand-in for SpaceKnife, which gives the answers written here. Each test is
// something a user does or sees.
// 真的页面，SpaceKnife 由替身来演，答复写在这里。每个测试都是用户会做、会看到的一件事。

import { readFileSync } from "node:fs";
import { type Options, type Stand, standIn } from "@spaceknife/plugin/testing";
import { afterEach, expect, test, vi } from "vitest";
import { textsFor } from "../src/texts";

const GB = 2 ** 30;
const file = (name: string, gb: number) => ({ name, path: `S:\\Videos\\${name}`, size_on_disk: gb * GB, size_on_disk_text: `${gb}.0 GB`, logical_size: gb * GB, modified: "2024-05-15T12:00:00Z" });
const film = file("film.mkv", 30);
const clip = file("clip.mp4", 10);

const found = (...results: ReturnType<typeof file>[]) => {
  const size = results.reduce((sum, r) => sum + r.size_on_disk, 0);
  return { results, matching_files: results.length, matching_size_on_disk: size, matching_size_on_disk_text: `${size / GB}.0 GB`, matching_logical_size: size, more: false, offset: 0, query: "", syntax: "skf", under: "S:\\" };
};
const scan = (state: "scanning" | "done") => ({ scan_id: "scan-1", state, roots: ["S:\\"], files: 2, folders: 1, items: 3, errors: 0, elapsed_s: 1, finished_at: null, logical_size: 0, size_on_disk: 0, size_on_disk_text: "0 B", method: "hard" as const, source: "scan" as const });

let user: Stand;
const page = () => document.body.textContent;
const rows = () => [...document.querySelectorAll<HTMLButtonElement>(".file")];

async function open({ answers, ...more }: Options = {}) {
  user = standIn({ answers: { find: found(film, clip), scan_status: scan("done"), list_scans: { scans: [] }, ...answers }, ...more });
  document.body.innerHTML = '<main id="app"></main>';
  vi.resetModules(); // so that main.ts runs again, as in a page that was just opened
  await import("../src/main");
}
afterEach(() => user?.close());

test("lists the files, with how much of them all each one is", async () => {
  await open();
  await vi.waitFor(() => expect(page()).toContain("2 files over 100 MB not changed for a year: 40.0 GB together."));
  expect(rows().map((r) => r.textContent)).toEqual(["film.mkv30.0 GBChanged May 15, 202475%", "clip.mp410.0 GBChanged May 15, 202425%"]);
  expect(user.called("find")[0].args).toMatchObject({ path: "S:\\", query: ">100 MB;m>1y" });
});

test("a click goes to the file in the picture; pointing at it lights it up there", async () => {
  await open();
  await vi.waitFor(() => expect(rows()).toHaveLength(2));
  rows()[1].dispatchEvent(new Event("pointerenter"));
  rows()[1].dispatchEvent(new Event("pointerleave"));
  rows()[1].click();
  await vi.waitFor(() => expect(user.happened).toContainEqual({ reveal: { scan_id: "scan-1", path: clip.path } }));
  expect(user.happened).toContainEqual({ hover: { scan_id: "scan-1", paths: [clip.path] } });
  expect(user.happened).toContainEqual({ hover: {} }); // nothing any more
});

test("the button leaves only these files in the picture", async () => {
  await open();
  await vi.waitFor(() => expect(rows()).toHaveLength(2));
  document.querySelector<HTMLButtonElement>(".sk-button")!.click();
  await vi.waitFor(() => expect(user.called("show")[0]?.args).toEqual({ scan_id: "scan-1", filter: ">100 MB;m>1y" }));
});

test("looks again in another folder and with another setting, but not when something is selected", async () => {
  await open();
  await vi.waitFor(() => expect(rows()).toHaveLength(2));
  const before = rows()[0];
  const here = { scan_id: "scan-1", folder: "S:\\", selected: "", filter: "", filter_syntax: "skf" };
  user.change({ scan: { ...here, selected: film.path } });
  user.change({ scan: { ...here, folder: "S:\\Videos" } });
  await vi.waitFor(() => expect(user.called("find")).toHaveLength(2));
  expect(user.called("find")[1].args.path).toBe("S:\\Videos");
  await vi.waitFor(() => expect(rows()).toHaveLength(2));
  expect(rows()[0]).not.toBe(before);
  user.set("age", "2y");
  await vi.waitFor(() => expect(page()).toContain("for two years"));
});

test("an answer that comes too late is not shown", async () => {
  let answer = (_: ReturnType<typeof found>) => {};
  await open({ answers: { find: ({ path }) => (path === "S:\\" ? new Promise((done) => (answer = done)) : found(clip)) } });
  await vi.waitFor(() => expect(user.called("find")).toHaveLength(1));
  user.change({ scan: { scan_id: "scan-1", folder: "S:\\Videos", selected: "", filter: "", filter_syntax: "skf" } });
  await vi.waitFor(() => expect(rows()).toHaveLength(1));
  answer(found(film, clip));
  await new Promise((done) => setTimeout(done, 20));
  expect(rows()).toHaveLength(1);
});

test("speaks the user's language, also when it changes while the page is open", async () => {
  await open({ language: "zh-CN" });
  await vi.waitFor(() => expect(page()).toContain("有 2 个超过 100 MB 的文件一年没有改过，一共 40.0 GB。"));
  user.change({ language: "en" });
  await vi.waitFor(() => expect(page()).toContain("Show only these in the picture"));
  user.change({ language: "ja" }); // there are no texts for it: English
  await vi.waitFor(() => expect(user.called("find")).toHaveLength(3));
  await vi.waitFor(() => expect(page()).toContain("not changed for a year"));
});

test("every choice of the setting has its words in each language", () => {
  const choices = [...readFileSync("plugin.toml", "utf8").matchAll(/value = "(\w+)"/g)].map((m) => m[1]);
  for (const language of ["en", "zh"]) expect(Object.keys(textsFor(language).periods)).toEqual(choices);
});

test("says so when nothing is open, nothing is found, or something may not be done", async () => {
  await open({ scan: null });
  await vi.waitFor(() => expect(page()).toContain("Open a scan first."));
  user.close();

  await open({ answers: { find: found() } });
  await vi.waitFor(() => expect(page()).toContain("There is no file over 100 MB here"));
  user.close();

  await open({ permissions: [] });
  await vi.waitFor(() => expect(page()).toContain("may not read your scans"));
  user.close();

  await open({ permissions: ["scan.read"] });
  await vi.waitFor(() => expect(rows()).toHaveLength(2));
  document.querySelector<HTMLButtonElement>(".sk-button")!.click();
  await vi.waitFor(() => expect(user.happened).toContainEqual({ toast: "This plugin may not change the picture. You can allow it in SpaceKnife's settings, under Plugins." }));
});

test("waits for a scan that is still running", async () => {
  let state: "scanning" | "done" = "scanning";
  await open({ answers: { scan_status: () => scan(state) } });
  await vi.waitFor(() => expect(page()).toContain("The scan is still running."));
  expect(user.called("find")).toHaveLength(0);
  state = "done";
  await vi.waitFor(() => expect(rows()).toHaveLength(2), 4000);
});

test("the name of a file is only text", async () => {
  await open({ answers: { find: found(file("<img src=x onerror=alert(1)>.iso", 5)) } });
  await vi.waitFor(() => expect(page()).toContain("<img src=x onerror=alert(1)>.iso"));
  expect(document.querySelector("img")).toBeNull();
});
