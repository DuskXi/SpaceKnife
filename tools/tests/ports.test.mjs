// The ports that browsers refuse to connect to are written down three times: in the program, in the
// Electron shell and here for the tests.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { listen, REFUSED } from "../ports.mjs";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const list = (text, from) => text.slice(text.indexOf(from)).split("[").at(from.includes("[u16") ? 2 : 1).split("]")[0].match(/\d+/g).map(Number);

test("the program, the shell and the tests avoid the same ports", () => {
  assert.deepEqual(list(read("crates/sk-server/src/ports.rs"), "const REFUSED: [u16"), REFUSED);
  assert.deepEqual(list(read("apps/electron-shell/src/shared/ports.ts"), "const REFUSED = "), REFUSED);
});

test("they are the ones that are refused, whoever listens", async () => {
  const why = async (port) => (await fetch(`http://127.0.0.1:${port}/`).then(() => "", (e) => e)).cause?.message;
  for (const port of REFUSED) assert.equal(await why(port), "bad port", `${port}`);
});

test("a server for a test is at another one", async () => {
  const ports = [6000, 6665, 40000];
  let at = 0;
  let closed = 0;
  const server = Object.assign(new EventEmitter(), {
    listen: (_port, _host, done) => ((at = ports.shift()), setImmediate(done)),
    address: () => ({ port: at }),
    close: (done) => (closed++, setImmediate(done)),
  });
  assert.equal(await listen(server), 40000);
  assert.equal(closed, 2);
});
