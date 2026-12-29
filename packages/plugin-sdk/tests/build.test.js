// What a build tells of the computer it was made on: nothing.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { build } from "vite";
import { spaceknife, withoutPaths } from "../vite.js";

const work = mkdtempSync(join(tmpdir(), "sk-build-"));
after(() => rmSync(work, { recursive: true, force: true }));
const write = (path, text) => {
  mkdirSync(join(work, path, ".."), { recursive: true });
  writeFileSync(join(work, path), text);
};

test("where a module came from is said without this computer's folders", () => {
  const ids = ["C:\\Users\\lenny\\kit\\node_modules\\vue\\index.js", "C:/Users/lenny/kit/shared.js", "C:/Users/lenny/kit/Row.vue?vue&type=script", "G:/plugin/src/main.ts"];
  const code = ids.map((id) => `// ${id.replaceAll("\\", "/")}\nlet a;`).join("\n");
  const root = process.platform === "win32" ? "G:/plugin" : "/plugin";
  const kept = process.platform === "win32" ? "G:/plugin/src/main.ts" : "main.ts";
  assert.equal(withoutPaths(code, ids, root), `// node_modules/vue/index.js\nlet a;\n// shared.js\nlet a;\n// Row.vue\nlet a;\n// ${kept}\nlet a;`);
  // what somebody wrote, and is no module, stays
  assert.equal(withoutPaths("// C:/Users/lenny/notes.txt\n", ids, root), "// C:/Users/lenny/notes.txt\n");
});

test("nor does a real build name a folder outside the plugin's", async () => {
  write("lenny/kit/hello.js", "export const hello = () => document.title;\n");
  write("plugin/index.html", '<script type="module" src="./main.js"></script>');
  write("plugin/main.js", 'import { hello } from "../lenny/kit/hello.js";\nconsole.log(hello());\n');
  write("plugin/plugin.toml", 'manifest = 1\n[page]\nentry = "index.html"\n');
  await build({ root: join(work, "plugin"), configFile: false, logLevel: "error", plugins: [spaceknife()] });
  const assets = join(work, "plugin/dist/assets");
  const code = readFileSync(join(assets, readdirSync(assets)[0]), "utf8");
  assert.match(code, /^\/\/.* hello\.js$/m);
  assert.doesNotMatch(code, /lenny/);
});

test("a build that has the user's home folder in it is neither checked, packed nor released", () => {
  const home = join(work, "Users", "lenny");
  write("Users/lenny/x", "");
  const run = (what) => spawnSync(process.execPath, [join(import.meta.dirname, "../bin.js"), what, "built"], { cwd: work, encoding: "utf8", env: { ...process.env, HOME: home, USERPROFILE: home, SPACEKNIFE_CLI: join(work, "there-is-none") } });
  write("built/plugin.toml", 'version = "0.1.0"\n');
  write("built/assets/a.js", "let a;\n");
  const said = home.replace(/^[a-z]:/i, "");
  for (const form of [said, said.replaceAll("\\", "/"), said.replaceAll("\\", "\\\\"), said.toUpperCase()]) {
    write("built/assets/b.js", `let a;\n"C:${form}/kit"`);
    for (const what of ["check", "pack", "release"]) {
      const { status, stderr } = run(what);
      assert.ok(status === 1 && /home folder.*\n {2}assets[\\/]b\.js:2\n/.test(stderr), `${what} ${form}: ${stderr}`);
    }
  }
  // somebody else's, or a name that only begins like it
  write("built/assets/b.js", `"C:${said}x/kit"`);
  assert.match(run("check").stderr, /Can't run/);
});
