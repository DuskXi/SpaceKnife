// @vitest-environment happy-dom
import { beforeEach, expect, it } from "vitest";

import type { SkApi } from "@/shared/api";

import { leftOut } from "./leftOut";
import { resetState, set } from "./store";

beforeEach(resetState);

it("says where it is: in a hidden folder, in the bin, or in one of them", () => {
  const says = (platform: string, state: object) => {
    window.sk = { platform } as unknown as SkApi;
    set({ views: { v1: { state: { has_trash: true, show_trash: true, hide_folders: true, hidden_folders: 1, ...state } } } as never });
    return leftOut("v1");
  };
  expect(says("win32", {})).toBe("在隐藏的文件夹里，没有画出");
  expect(says("win32", { show_trash: false })).toBe("在隐藏的文件夹或回收站里，没有画出");
  expect(says("win32", { show_trash: false, hidden_folders: 0 })).toBe("在回收站里，没有画出");
  expect(says("darwin", { show_trash: false, hide_folders: false })).toBe("在废纸篓里，没有画出");
  expect(says("linux", { show_trash: false, has_trash: false })).toBe("在隐藏的文件夹里，没有画出");
});
