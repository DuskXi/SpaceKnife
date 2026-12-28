// The Worker behind https://dl.spaceknife.kaltsit.dev (docs/packaging.md, section 9): files.js says
// what it hands out, counts.js what it counts. Every request comes to the default entry, which counts
// and passes it on to `Files`; Cloudflare's cache stands between the two (wrangler.jsonc).
import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";

import { cameFrom, Counts, started } from "./counts.js";
import { answer, serve } from "./files.js";

// another name starts another, empty count ("downloads" had the trials before the launch)
const counter = (env) => env.COUNTER.getByName("releases");

/** Asked only for what the cache doesn't have. */
export class Files extends WorkerEntrypoint {
  fetch(request) {
    return serve(request, (tag, file) => this.ctx.waitUntil(counter(this.env).fetched(tag, file).catch(() => {})));
  }
}

export class Counter extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.counts = new Counts(ctx.storage.sql);
  }
  served(tag, file, from) {
    this.counts.serve(tag, file, from);
  }
  fetched(tag, file) {
    this.counts.fetch(tag, file);
  }
  report() {
    return this.counts.report();
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/counts.json" && request.method === "GET")
      return answer(JSON.stringify(await counter(env).report()), 200, "public, max-age=300", { "Content-Type": "application/json" });
    const from = cameFrom(request);
    // the cache tells copies apart by the whole address: only the part that names the file's
    // contents gets there
    const version = url.searchParams.get("v") ?? "";
    url.search = /^[0-9a-f]{16}$/.test(version) ? `?v=${version}` : "";
    const res = await ctx.exports.Files.fetch(new Request(url, request));
    const file = started(request);
    // counting never holds a download up, nor stops one
    if (file && (res.status === 200 || res.status === 206)) ctx.waitUntil(counter(env).served(file.tag, file.file, from).catch(() => {}));
    return res;
  },
};
