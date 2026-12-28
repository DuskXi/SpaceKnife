// Requests to a model service: always through the program (sk.net.fetch), which knows the address
// and the key; what isn't a success comes out as a Problem (errors.js).

import { netProblem, Problem, problemOf } from "./errors.js";

/** The program takes messages of 1 MB, counted in bytes; a request goes in one. */
export const MAX_REQUEST = 1_000_000;

const encoder = new TextEncoder();
export const bytesOf = (text) => encoder.encode(text).length;

/** Sends a request; resolves with the answer's head once it is a success. */
export async function request(endpoint, path, { body, signal, headers } = {}) {
  const text = body === undefined ? undefined : JSON.stringify(body);
  if (text !== undefined && bytesOf(text) > MAX_REQUEST) throw problemOf(413, "the request is larger than 1 MB");
  let r;
  try {
    r = await sk.net.fetch({ endpoint, path, body: text, headers: { ...(text === undefined ? {} : { "content-type": "application/json" }), ...headers }, signal });
    if (r.ok) return r;
    // (what an error says may itself be cut off)
    const said = await r.text().catch(() => "");
    throw problemOf(r.status, said, r.headers.get("retry-after"));
  } catch (e) {
    if (signal?.aborted) throw signal.reason;
    // the address is there, so it is the key that isn't: gone since it was entered, or locked
    if (e?.code === "NOT_CONFIGURED" && (await sk.endpoints.get(endpoint).catch(() => null))) throw new Problem("no_key");
    throw netProblem(e);
  }
}

/** The answer as JSON. */
export async function json(endpoint, path, options) {
  const r = await request(endpoint, path, options);
  const text = await r.text().catch((e) => {
    throw options?.signal?.aborted ? options.signal.reason : netProblem(e);
  });
  try {
    return JSON.parse(text);
  } catch {
    // a web page, most of the time: the address is another program's, or lacks a part
    throw problemOf(404, "");
  }
}
