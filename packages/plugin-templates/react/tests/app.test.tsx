import { standIn } from "@spaceknife/plugin/testing";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { App } from "../src/App";
import { elsewhere, photos, videos } from "./items";

afterEach(cleanup);

test("lists what is largest, and shows it in the picture", async () => {
  const user = standIn({ answers: { list_children: { items: [videos, photos], total: 2 } } });
  render(<App />);
  await screen.findByText("Photos");
  fireEvent.click(screen.getByText("Videos"));
  expect(user.happened).toContainEqual({ reveal: { scan_id: "scan-1", path: videos.path } });
});

test("goes along when the user goes to another folder", async () => {
  const user = standIn({ answers: { list_children: ({ path }) => ({ items: path === elsewhere.folder ? [] : [videos], total: 1 }) } });
  render(<App />);
  await screen.findByText("Videos");
  user.change({ scan: elsewhere });
  await screen.findByText("There is nothing in this folder.");
});

test("says what is missing, in the user's language", async () => {
  standIn({ scan: null, language: "zh-CN" });
  render(<App />);
  await screen.findByText(/先打开一次扫描/);
});
