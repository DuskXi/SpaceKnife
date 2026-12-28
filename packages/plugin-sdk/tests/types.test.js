// The declarations against the program's own v1.js: neither can have something the other hasn't, and
// what people write is told apart from what they mistype.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import ts from "typescript";

const at = (name) => fileURLToPath(new URL(`../${name}`, import.meta.url)).replaceAll("\\", "/");

/** What the compiler says of `files` (name → text) next to index.d.ts. */
function problems(files, strict = true) {
  const options = { strict, noEmit: true, allowJs: true, checkJs: true, skipLibCheck: false, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, lib: ["lib.es2023.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"], types: [] };
  const host = ts.createCompilerHost(options);
  const own = new Map(Object.entries(files).map(([name, text]) => [at(name), text]));
  const { getSourceFile, fileExists, readFile } = host;
  host.fileExists = (f) => own.has(f) || fileExists(f);
  host.readFile = (f) => own.get(f) ?? readFile(f);
  host.getSourceFile = (f, target, ...more) => (own.has(f) ? ts.createSourceFile(f, own.get(f), target, true) : getSourceFile(f, target, ...more));
  const program = ts.createProgram([at("index.d.ts"), ...own.keys()], options, host);
  return ts.getPreEmitDiagnostics(program).map((d) => {
    const line = d.file ? d.file.getLineAndCharacterOfPosition(d.start).line + 1 : 0;
    return { file: d.file?.fileName.split("/").at(-1), line, text: ts.flattenDiagnosticMessageText(d.messageText, "\n") };
  });
}

/** The top names of the object that v1.js makes, and of those in it. */
function names(source) {
  const file = ts.createSourceFile("v1.js", source, ts.ScriptTarget.ES2022, true);
  const found = [];
  const visit = (n) => {
    if (ts.isVariableDeclaration(n) && n.name.getText() === "sk" && n.initializer && ts.isObjectLiteralExpression(n.initializer))
      for (const p of n.initializer.properties) {
        found.push(p.name.getText());
        if (p.initializer && ts.isObjectLiteralExpression(p.initializer)) for (const q of p.initializer.properties) found.push(`${p.name.getText()}.${q.name.getText()}`);
      }
    ts.forEachChild(n, visit);
  };
  visit(file);
  return found;
}

test("v1.js is what the declarations say", () => {
  const source = readFileSync(at("generated/v1.js"), "utf8");
  const typed = source.replace("  const sk = {", '  /** @type {import("./index.d.ts").Sk} */\n  const sk = {');
  assert.notEqual(typed, source);
  // (v1.js is not written for the checker: only what it says about `sk` itself counts)
  const wrong = (text) => {
    const lines = text.split("\n");
    const first = lines.findIndex((l) => l.startsWith("  const sk = {")) + 1;
    const last = lines.findIndex((l, i) => i > first && l.startsWith("  };")) + 1;
    return problems({ "v1.check.js": text }, false).filter((d) => d.file === "v1.check.js" && d.line >= first && d.line <= last && !/^Type 'E' cannot be used to index type/.test(d.text));
  };
  assert.deepEqual(wrong(typed), []);
  // one more there, or one less, is found
  assert.equal(wrong(typed.replace("    busy,\n", "    busy,\n    other: 1,\n")).length, 1);
  assert.equal(wrong(typed.replace("    busy,\n", "")).length, 1);
  const all = names(source);
  assert.ok(all.includes("tools.call") && all.includes("ready"), all.join());
  const use = all.map((n) => `void sk.${n};`).join("\n");
  assert.deepEqual(problems({ "names.check.ts": use }), []);
});

test("a mistake is a mistake, and what is right is not", () => {
  const right = `
    const { items } = await sk.tools.call("list_children", { scan_id: "s", limit: 5 });
    const [first] = items; const size: number = first.size_on_disk;
    const all = await sk.tools.call("list_drives");
    const free: number = all.drives[0].free;
    const s = await sk.tools.call("survey", { scan_id: "s", sets: { git: { name: [".git"] } }, tables: { t: { of: "git", limit: 3 } } });
    const more: boolean = s.tables.t.more;
    sk.on("command", ({ id }) => id.length); sk.on("stop", () => {});
    const off: () => void = sk.on("context", (c) => c.scan?.selected.length);
    export { size, free, more, off };`;
  assert.deepEqual(problems({ "right.check.ts": right }), []);
  for (const line of [
    `(await sk.tools.call("list_children", { scan_id: "s" })).item;`,
    `(await sk.tools.call("list_children", { scan_id: "s" })).items[0].sizeOnDisk;`,
    `await sk.tools.call("list_childs", { scan_id: "s" });`,
    `await sk.tools.call("list_children", { scan: "s" });`,
    `await sk.tools.call("list_children", {});`,
    `sk.on("contxt", () => {});`,
    `(await sk.context()).scan.folder;`,
    `sk.stor.get("a");`,
  ])
    assert.equal(problems({ "wrong.check.ts": `${line}\nexport {};` }).length, 1, line);
});
