// @vitest-environment happy-dom
import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";

import type { KnownSpan } from "@/lib/knownPath";
import type { KnownPlace } from "@/protocol/generated";

import KnownPath from "./KnownPath.vue";

const place = (patch: Partial<KnownPlace> = {}): KnownPlace => ({ id: "steam", name: "Steam library", kind: "game", sure: "known", note: "", why: ["steamapps is in it"], first: null, last: null, pack: null, ...patch });
const parts = ["C:", "Games", "Steam", "steamapps", "common", "Ember Harbor"];
const span = (patch: Partial<KnownPlace> = {}): KnownSpan => ({ from: 2, to: 4, place: place(patch) });

describe("KnownPath", () => {
  it("brackets a place's parts; the text stays the path, the name is not in it", () => {
    const w = mount(KnownPath, { props: { parts, spans: [span()] } });
    expect(w.text()).toBe("C:\\Games\\Steam\\steamapps\\common\\Ember Harbor");
    expect(w.find(".kp").text()).toBe("Steam\\steamapps\\common");
    expect(w.find(".kp-name").attributes("data-name")).toBe("Steam library");
    expect(w.find(".kp").attributes("title")).toBe("Steam library\nsteamapps is in it");
    expect(w.find(".kp").classes()).not.toContain("like");
  });

  it("has no light for one that is only named like a place, and says so", () => {
    const w = mount(KnownPath, { props: { parts, spans: [span({ sure: "name_only" })] } });
    expect(w.find(".kp").classes()).toContain("like");
    expect(w.find(".kp-name").attributes("data-name")).toBe("像是 Steam library");
  });

  it("breaks after a separator only, and never where it has one line", () => {
    expect(mount(KnownPath, { props: { parts } }).findAll("wbr")).toHaveLength(5);
    expect(mount(KnownPath, { props: { parts, fit: true } }).findAll("wbr")).toHaveLength(0);
  });

  it("writes a POSIX path with one slash at the root", () => {
    expect(mount(KnownPath, { props: { parts: ["/", "home", "lenny"] } }).text()).toBe("/home/lenny");
  });

  it("is a row of buttons in the toolbar, the last one named for what it does", async () => {
    const w = mount(KnownPath, { props: { parts, spans: [span()], look: "crumbs", lastLabel: "edit the path" }, slots: { default: "<i>note</i>" } });
    const crumbs = w.findAll("button");
    expect(crumbs.map((b) => b.text())).toEqual(parts);
    expect(crumbs[5]!.attributes("aria-label")).toBe("edit the path");
    await crumbs[3]!.trigger("click");
    expect(w.emitted("pick")).toEqual([[3]]);
    expect(w.find("i").text()).toBe("note");
  });

  it("keeps the name of a place that gave up its parts", () => {
    const w = mount(KnownPath, { props: { parts, spans: [span()], look: "crumbs", cut: 3 } });
    expect(w.findAll("button").map((b) => b.text())).toEqual(["C:", "Ember Harbor"]);
    expect(w.find(".kp.plate .kp-name").attributes("aria-label")).toBe("Steam library");
  });
});
