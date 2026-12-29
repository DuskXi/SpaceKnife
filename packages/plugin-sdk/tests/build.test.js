// What a build tells of the computer it was made on: nothing.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, test } from "node:test";
import { build } from "vite";
import { spaceknife, withoutPaths } from "../vite.js";

const work = mkdtempSync(join(tmpdir(), "sk-build-"));
after(() => rmSync(work, { recursive: true, force: true }));
const write = (path, text) => {
  mkdirSync(join(work, path, ".."), { recursive: true });
  writeFileSync(join(work, path), text);
};

test("the files of the modules are named without this computer's folders", () => {
  const [drive, root] = process.platform === "win32" ? ["C:", "G:/lenny/plugin"] : ["", "/srv/lenny/plugin"];
  const kit = `${drive}/Users/lenny/kit`;
  const ids = [`${kit}/node_modules/vue/index.js`.replaceAll("/", process.platform === "win32" ? "\\" : "/"), `${kit}/shared.js`, `${kit}/Row.vue?vue&type=script`, `${root}/src/main.ts`, `${root}/src/App.vue?vue&type=script&src=${root}/src/App.vue&lang.ts`];
  const is = (code, then) => assert.equal(withoutPaths(code, ids, root), then);
  // above a module, as the bundler writes it
  is(`// ${kit}/node_modules/vue/index.js\nlet a;`, "// node_modules/vue/index.js\nlet a;");
  is(`//#region ${kit}/shared.js`, "//#region shared.js");
  is(`// ${kit}/Row.vue?vue&type=script`, "// Row.vue?vue&type=script");
  is("// src/main.ts", "// src/main.ts");
  is(`// src/App.vue?vue&type=script&src=${root}/src/App.vue&lang.ts`, "// src/App.vue?vue&type=script&lang.ts");
  // from the folder that the command was run in
  const here = resolve("elsewhere/kit/a.js").replaceAll("\\", "/");
  assert.equal(withoutPaths("// elsewhere/kit/a.js\n// other.js", [here], root), "// a.js\n// other.js");
  // in a text, as Vue and React write it while developing
  is(`["__file", "${root}/src/App.vue"]`, '["__file", "src/App.vue"]');
  is(`f = ${JSON.stringify(`${root}/src/main.ts`.replaceAll("/", "\\"))};`, process.platform === "win32" ? 'f = "src/main.ts";' : `f = ${JSON.stringify(`${root}/src/main.ts`.replaceAll("/", "\\"))};`);
  // what is no module's file stays as somebody wrote it
  for (const code of [`// ${kit}/notes.txt`, `"${root}"`, "// a / b", 'fetch("/api/a")', `x = "${kit}/shared.js.txt"`]) is(code, code);
});

test("nor does a real build, or its source map, name a folder outside the plugin's", async () => {
  write("lenny/kit/hello.js", "export const hello = () => document.title;\n");
  write("plugin/index.html", '<script type="module" src="./main.js"></script>');
  write("plugin/main.js", 'import { hello } from "kit/hello.js";\nconsole.log(hello());\n');
  write("plugin/plugin.toml", 'manifest = 1\n[page]\nentry = "index.html"\n');
  mkdirSync(join(work, "plugin/node_modules"));
  symlinkSync(join(work, "lenny/kit"), join(work, "plugin/node_modules/kit"), "junction"); // as npm link does
  const assets = join(work, "plugin/dist/assets");
  for (const sourcemap of [false, true, "inline"]) {
    await build({ root: join(work, "plugin"), configFile: false, logLevel: "error", plugins: [spaceknife()], build: { sourcemap } });
    const files = readdirSync(assets).map((f) => readFileSync(join(assets, f), "utf8"));
    const inline = files.flatMap((f) => [...f.matchAll(/base64,(\S+)/g)].map((m) => Buffer.from(m[1], "base64").toString()));
    const all = [...files, ...inline];
    assert.equal(all.length, sourcemap ? 2 : 1);
    assert.match(files[0], /^\/\/.* hello\.js$/m);
    for (const f of all) assert.ok(!f.includes("lenny") && !f.includes(work) && !f.includes(work.replaceAll("\\", "/")), f.slice(0, 2000));
    const map = all.find((f) => f.startsWith("{"));
    if (map) assert.deepEqual(JSON.parse(map).sources, ["hello.js", "../../main.js"]);
  }
});
