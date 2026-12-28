import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: {}, session: {}, WebContentsView: class {} }));

import { httpOf, keptIn, mayRequest, placeOf, resolverRules } from "./pluginView";
import { Rate } from "../shared/rate";

describe("a plugin's view", () => {
  it("asks for its own files only", () => {
    const base = "skplugin://lenny.page.localhost/";
    for (const ok of [`${base}web/index.html`, `${base}_sk/v1.js`, "data:image/png;base64,AA", "blob:null/1"]) expect(mayRequest(ok, base)).toBe(true);
    for (const no of ["skplugin://lenny.other.localhost/a", "skplugin://lenny.page.localhost.evil.test/", "http://127.0.0.1:1/", "https://example.com/", "app://spaceknife/index.html", "file:///etc/passwd", "ws://127.0.0.1:1/v1"]) {
      expect(mayRequest(no, base), no).toBe(false);
    }
  });

  it("is stopped above 16 MB in a second", () => {
    const b = new Rate();
    expect(b.over(16 << 20, 1000)).toBe(false);
    expect(b.over(16 << 20, 2000)).toBe(false);
    expect(b.over(1, 2999)).toBe(true);
  });

  it("is stopped above 500 messages in a second, however short", () => {
    const b = new Rate();
    for (let i = 0; i < 500; i++) expect(b.over(0, 1000)).toBe(false);
    expect(b.over(0, 1999)).toBe(true);
    expect(b.over(0, 2000)).toBe(false);
  });

  it("knows from the process whether Linux keeps it in", () => {
    const status = (ids: string, filter: string) => `Name:\telectron\nNSpid:\t${ids}\nSeccomp:\t${filter}\nSeccomp_filters:\t2\n`;
    expect(keptIn(status("4711\t12", "2"))).toBe(true);
    expect(keptIn(status("4711", "2"))).toBe(false);
    expect(keptIn(status("4711\t12", "0"))).toBe(false);
    expect([keptIn(null), keptIn("Name:\tx\n")]).toEqual([null, null]);
  });

  it("resolves no names", () => {
    expect(resolverRules(false)).toBe("MAP * ~NOTFOUND , EXCLUDE 127.0.0.1");
    expect(httpOf("ws://127.0.0.1:4711/v1")).toBe("http://127.0.0.1:4711");
    expect(placeOf({ x: 1.4, y: 2.5, width: 0, height: 10.2 })).toEqual({ x: 1, y: 3, width: 1, height: 10 });
  });
});
