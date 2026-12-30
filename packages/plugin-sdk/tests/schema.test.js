// The manifest's JSON Schema, for editors: it takes the plugins there are, and says where one is wrong.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import Ajv from "ajv/dist/2020.js";
import { parse } from "smol-toml";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const validate = new Ajv({ allErrors: true, strict: false }).compile(JSON.parse(read("../generated/plugin.schema.json")));
const wrong = (toml) => (validate(parse(toml)) ? [] : validate.errors.map((e) => `${e.instancePath} ${e.message} ${JSON.stringify(e.params)}`));

const FULL = `
manifest = 1
id = "lenny.space-report"
version = "1.2.0"
name = "Space report"
description = "What takes up the space."
author = "Lenny"
homepage = "https://github.com/lenny/space-report"
[i18n.zh]
name = "空间报告"
[requires]
api = 1
host = ">=0.3.8"
[page]
entry = "index.html"
opens = ["panel", "tab"]
[[permissions]]
use = "scan.read"
why = "To add up what is in each folder."
i18n.zh.why = "把每个文件夹里的东西加起来。"
[[settings]]
key = "unit"
type = "choice"
title = "Unit"
default = "auto"
options = [{ value = "auto", title = "Automatic" }, { value = "gb", title = "GB" }]
`;

test("takes the plugins of this repository, and a full one", () => {
  const folder = new URL("../../../tests/plugins/isolation/", import.meta.url);
  const all = readdirSync(folder, { withFileTypes: true }).filter((d) => existsSync(new URL(`${d.name}/plugin.toml`, folder)));
  assert.ok(all.length >= 3);
  for (const d of all) assert.deepEqual(wrong(read(`../../../tests/plugins/isolation/${d.name}/plugin.toml`)), [], d.name);
  assert.deepEqual(wrong(FULL), []);
});

test("says where one is wrong", () => {
  for (const [from, to] of [
    ['use = "scan.read"', 'use = "scan.reed"'],
    ['opens = ["panel", "tab"]', 'opens = ["sidebar"]'],
    ["[[permissions]]", "[[permission]]"],
    ['why = "To add up what is in each folder."', ""],
    ["manifest = 1", ""],
    ['id = "lenny.space-report"', 'id = "Space Report"'],
    ['type = "choice"', 'type = "chioce"'],
  ])
  {
    assert.ok(FULL.includes(from), from);
    assert.notDeepEqual(wrong(FULL.replace(from, to)), [], to || `without ${from}`);
  }
});
