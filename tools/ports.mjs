// A server for a test at a port that the system picks, but for those that browsers and Node's fetch
// refuse to connect to (crates/sk-server/src/ports.rs says why, and has the same list;
// tests/ports.test.mjs holds them together).

export const REFUSED = [1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080];

/** `server` (http or net) listens at `host`; its port. */
export async function listen(server, host = "127.0.0.1", port = 0) {
  for (let n = 0; n < 32; n++) {
    await new Promise((ok, no) => server.once("error", no).listen(port, host, () => (server.off("error", no), ok())));
    const got = server.address().port;
    if (port || !REFUSED.includes(got)) return got;
    await new Promise((ok) => server.close(ok));
  }
  throw new Error("the system picks only ports that browsers refuse to connect to");
}
