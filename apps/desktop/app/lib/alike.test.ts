// @vitest-environment happy-dom
// A legend and its bar point each other out: the same thing stays, the others fade; the row for the
// small ones stands for each of them.

import { mount } from "@vue/test-utils";
import { expect, it } from "vitest";
import { defineComponent, h, ref } from "vue";

import StackBar from "@/components/ui/charts/StackBar.vue";

import { alike, provideAlike, REST, useAlike } from "./alike";

const seg = (key: string) => ({ key, share: 0.25, color: "#112233", title: key });
const Volume = defineComponent({ setup: () => { const a = useAlike(); return () => h(StackBar, { segments: ["video", "font"].map(seg), alike: a }); } });
const Page = defineComponent({
  setup() {
    const a = alike(ref(new Set(["font", "disk"])));
    provideAlike(a);
    return () => h("div", [h("ul", ["video", "image", REST].map((k) => h("li", { key: k, id: k, ...a.of(k) }, k))), h(StackBar, { segments: ["video", "image", REST].map(seg), alike: a }), h(Volume)]);
  },
});

it("fades what is something else, on every bar, and nothing once the pointer has gone", async () => {
  const w = mount(Page);
  const [bar, volume] = w.findAll(".stackbar");
  const faded = () => [w.findAll("li"), bar!.findAll("span"), volume!.findAll("span")].map((l) => l.map((x) => (x.classes("dim") ? 0 : 1)).join(""));
  expect(faded()).toEqual(["111", "111", "11"]);
  await w.find("#video").trigger("mouseenter");
  expect(faded()).toEqual(["100", "100", "10"]);
  await w.find("#video").trigger("mouseleave");
  // the other way: a piece of a volume's bar, which is one of the small ones in the legend
  await volume!.findAll("span")[1]!.trigger("mouseenter");
  expect(faded()).toEqual(["001", "001", "01"]);
  await volume!.findAll("span")[1]!.trigger("mouseleave");
  await w.find(`#${REST}`).trigger("mouseenter");
  expect(faded()).toEqual(["001", "001", "01"]);
  await w.find(`#${REST}`).trigger("mouseleave");
  expect(faded()).toEqual(["111", "111", "11"]);
});
