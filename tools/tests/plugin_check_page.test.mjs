// What the page that tries the plugins' walls says about WebRTC (crates/sk-core/src/plugins/page/
// check.html): the real web views are tried in tests/plugins/isolation.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const page = readFileSync(new URL("../../crates/sk-core/src/plugins/page/check.html", import.meta.url), "utf8");
const script = page.split("<script>")[1].split("</script>")[0];

/** What it says when RTCPeerConnection finds `candidates`; null: there is no such thing. `ends`: it says
 *  that these were all. */
async function said(candidates, ends = true, onLine = true) {
  const out = [];
  const timers = [];
  let now = 0;
  class Connection {
    createDataChannel() {}
    async createOffer() {}
    async setLocalDescription() {
      if (candidates === "broken") throw new Error("not here");
      for (const c of candidates) this.onicecandidate?.({ candidate: { candidate: c } });
      if (ends) this.onicecandidate?.({ candidate: null });
    }
  }
  const context = vm.createContext({
    location: { hash: "#1-2" },
    navigator: { onLine },
    document: { body: { append() {} }, createElement: () => ({}) },
    fetch: async () => {},
    WebSocket: class {},
    setTimeout: (f, after, ...args) => void timers.push([now + after, () => f(...args)]),
    skPlugin: { post: (text) => out.push(text) },
    ...(candidates ? { RTCPeerConnection: Connection } : {}),
  });
  context.window = context;
  vm.runInContext(script, context);
  const settled = () => new Promise((ok) => setImmediate(ok));
  await settled();
  // (the first ten seconds: what the shell waits)
  for (;;) {
    timers.sort((a, b) => a[0] - b[0]);
    if (!timers.length || timers[0][0] > 10_000) break;
    const [at, f] = timers.shift();
    now = at;
    f();
    await settled();
  }
  return out;
}

const udp = "candidate:1 1 udp 2122260223 192.0.2.1 50000 typ host";
const tcp = "candidate:2 1 tcp 1518280447 192.0.2.1 9 typ host tcptype active";

test("an address to send from over UDP is a way out", async () => {
  assert.deepEqual(await said([udp, tcp]), ["webrtc", "checked"]);
});

test("none, and nothing that could have any, is none", async () => {
  assert.deepEqual(await said([]), ["checked"]);
  assert.deepEqual(await said(null), ["checked"]);
  assert.deepEqual(await said([tcp]), ["checked"]);
});

test("when it doesn't come to an end without a network, it wasn't tried", async () => {
  assert.deepEqual(await said([], false, false), ["unsure"]);
  // (what was found before still counts)
  assert.deepEqual(await said([udp], false, false), ["webrtc", "unsure"]);
});

test("when it doesn't with one, the page says nothing, and no plugin is opened", async () => {
  assert.deepEqual(await said([], false), []);
  assert.deepEqual(await said("broken"), []);
  assert.deepEqual(await said("broken", false, false), ["unsure"]);
});
