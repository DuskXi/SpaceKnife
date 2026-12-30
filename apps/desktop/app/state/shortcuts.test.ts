// @vitest-environment happy-dom
// Delete puts into the delete basket whatever has the focus (UI-MAIN-46): the row of a list the
// keyboard is on, else the selected item; not out of a question, a menu or the basket itself.

import { mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h, withDirectives } from "vue";

import { type AppState, activeTab, get, resetState, set } from "@/state/store";
import { Kind } from "@/visual/frame";

const basketAdd = vi.fn(async (_s: string, _n: number, _g?: number | null) => undefined);
vi.mock("@/state/actions", async (orig) => ({ ...(await orig<typeof import("@/state/actions")>()), basketAdd: (s: string, n: number, g?: number | null) => basketAdd(s, n, g), call: vi.fn(async () => ({ generation: 4, nodes: [], inside: [] })) }));
const { onKey } = await import("./shortcuts");
const { vPoint } = await import("@/lib/vPoint");

/** a list as in the details panel, a dialog and the basket */
const Window = defineComponent({
  setup: () => () =>
    h("div", [
      withDirectives(h("button", { id: "file" }), [[vPoint, { view: "v1", nodes: [21], generation: 3 }]]),
      withDirectives(h("button", { id: "moved" }), [[vPoint, { view: "v1", nodes: [31, 32], was: [32] }]]),
      withDirectives(h("li", [h("button", { id: "group" })]), [[vPoint, { view: "v1", nodes: [7], purpose: "video" }]]),
      h("button", { id: "tool" }),
      h("input", { id: "text" }),
      h("div", { "aria-modal": "true" }, h("button", { id: "ask" })),
      h("div", { role: "menu" }, h("button", { id: "menu", role: "menuitem" })),
      h("aside", { class: "basket-drawer" }, h("button", { id: "basket" })),
    ]),
});
let w: ReturnType<typeof mount>;
let keyboard = false;
const matches = Element.prototype.matches;
/** the focus comes to `id`, with a click or by the keyboard, and Delete is pressed */
function press(id: string, how: "click" | "tab" = "click"): number[] {
  basketAdd.mockClear();
  keyboard = how === "tab";
  const el = w.find(`#${id}`).element;
  el.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  el.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
  return basketAdd.mock.calls.map((c) => c[1]);
}
const picture = (selected: number | null) => {
  const frame = { node: [7, 11], kind: [Kind.FOLDER, Kind.FILE], info: { seq: 1, generation: 4, selected_row: selected } };
  set({ views: { v1: { state: { scan_id: "s1", selected }, frame, info: frame.info } } as unknown as AppState["views"] });
};

beforeEach(() => {
  resetState();
  set({ settings: { values: {} } as never });
  const tab = activeTab();
  set({ tabs: [{ ...tab, kind: "scan", scanId: "s1", viewIds: ["v1"], focusedView: "v1" } as unknown as typeof tab] });
  picture(1);
  vi.spyOn(Element.prototype, "matches").mockImplementation(function (this: Element, q: string) {
    return q === ":focus-visible" ? keyboard : matches.call(this, q);
  });
  w = mount(Window, { attachTo: document.body });
  window.addEventListener("keydown", onKey);
});
afterEach(() => {
  window.removeEventListener("keydown", onKey);
  w.unmount();
  vi.restoreAllMocks();
});

describe("Delete", () => {
  it("takes the selected item, also right after a click on a row, which leaves the focus there", () => {
    expect(["file", "moved", "group", "tool"].map((id) => press(id))).toEqual([[11], [11], [11], [11]]);
    expect(basketAdd).toHaveBeenLastCalledWith("s1", 11, 4);
  });

  it("takes the row the keyboard is on, in the numbering it was read in", () => {
    expect(press("file", "tab")).toEqual([21]);
    expect(basketAdd).toHaveBeenLastCalledWith("s1", 21, 3);
    // of a move: where it is now; no numbering of its own: the picture's
    expect(press("moved", "tab")).toEqual([31]);
    expect(basketAdd).toHaveBeenLastCalledWith("s1", 31, 4);
    // a row for many files is no item: the selected one
    expect(press("group", "tab")).toEqual([11]);
  });

  it("does nothing with nothing selected, in a text field, a question, a menu and the basket", () => {
    expect(["text", "ask", "menu", "basket"].map((id) => press(id, "tab"))).toEqual([[], [], [], []]);
    picture(null);
    expect(["file", "group", "tool"].map((id) => press(id))).toEqual([[], [], []]);
    expect(get().basket).toBeNull();
  });
});
