// The Vite plugin. `vite build` writes a folder that SpaceKnife can install. `vite` shows the page in a
// frame that stands in for SpaceKnife's window (preview/): the page has the program's own v1.js and
// v1.css, the tools are answered by spaceknife-cli.
import { randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { parse } from "smol-toml";
import { openTools, runCli } from "./cli.js";

const own = (name) => readFileSync(new URL(name, import.meta.url), "utf8");

/** What the page may do is what it may do in SpaceKnife (sk-core's page/mod.rs), and besides what Vite
 *  needs: its socket, and scripts within the page. */
const POLICY = [
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "media-src 'self' data: blob:",
  "connect-src 'self' ws:",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

/** Whether a request comes from this computer: with `vite --host` others can open the page too, and the
 *  key is in it. */
export const fromHere = (address = "") => /^(::ffff:)?127\.|^::1$/.test(address);

/** What says where the build was made: whole paths, with the user's name in them. Bundlers write where
 *  a module came from above it, frameworks into what they need while developing, source maps the lot.
 *  Every one of `ids`, the modules' files, becomes a path within the plugin; one from outside begins at
 *  node_modules, or is only a name. Nothing else is touched. */
export function withoutPaths(code, ids, root) {
  const short = shorten(ids, root);
  return code
    .replace(/^(\s*\/\/(?:#region)? ?)(\S.*)$/gm, (line, start, path) => start + (short(path) ?? path))
    .replace(/(["'`])((?:[a-z]:[\\/]|\/)[^"'`\n]+)\1/gi, (text, quote, path) => (short(path) ? quote + short(path) + quote : text));
}

/** `short(path)`: what is written instead of a path; undefined when it is none of `ids`. */
function shorten(ids, root) {
  const plain = (path) => path.replace(/\\+/g, "/");
  const from = `${plain(resolve(root)).replace(/\/$/, "")}/`;
  const files = new Set(ids.map((id) => plain(id).split("?")[0]));
  return (path) => {
    const [name, ...query] = plain(path).split("?");
    // (bundlers write them from the folder that the command was run in, which need not be the plugin's)
    const file = [name, plain(resolve(root, name)), plain(resolve(name))].find((f) => files.has(f));
    if (!file) return;
    const at = file.lastIndexOf("/node_modules/");
    const inside = file.startsWith(from) ? file.slice(from.length) : at < 0 ? basename(file) : file.slice(at + 1);
    // (`?vue&type=script&src=<the whole path of the other file>`)
    return [inside, ...query.map((q) => q.replace(/&src=[^&]*/, ""))].join("?");
  };
}

/** The channel under v1.js: here it goes to the frame around the page. */
const CHANNEL = `(() => {
  if (window.parent === window) return location.replace("/__sk/");
  const page = Math.random();
  let hear;
  // SpaceKnife's pages have none of these either: better to hear of it here
  for (const name of ["localStorage", "sessionStorage", "indexedDB", "caches"]) Object.defineProperty(window, name, { get() { throw new DOMException(name + " isn't there in SpaceKnife: use sk.store", "SecurityError"); } });
  for (const name of ["alert", "confirm", "prompt"]) window[name] = () => { throw new Error(name + "() isn't there in SpaceKnife"); };
  addEventListener("message", (e) => { if (e.source === parent && e.origin === location.origin && e.data?.page === page) hear?.(e.data.message); });
  window.__sk = { post: (m) => parent.postMessage({ page, message: JSON.parse(JSON.stringify(m)) }, location.origin), listen: (f) => (hear = f) };
})();
`;

export function spaceknife({ data = "sample" } = {}) {
  let root;
  let out;
  let building = false;
  const manifest = () => parse(readFileSync(join(root, "plugin.toml"), "utf8"));
  return {
    name: "spaceknife",
    config: () => ({
      base: "./", // the plugin's address isn't known here
      // As people wrote it: whoever installs a plugin can read what it does
      build: { outDir: "dist", target: ["chrome111", "safari16.4"], modulePreload: { polyfill: false }, minify: false },
    }),
    configResolved(c) {
      root = c.root;
      building = c.command === "build";
      out = join(root, c.build.outDir);
    },
    transformIndexHtml: {
      order: "post",
      handler: (html) => ({
        html: html.replaceAll(" crossorigin", ""),
        tags: [
          { tag: "link", attrs: { rel: "stylesheet", href: "/_sk/v1.css" }, injectTo: "head-prepend" },
          { tag: "script", attrs: { src: "/_sk/v1.js" }, injectTo: "head-prepend" },
        ],
      }),
    },

    configureServer(server) {
      const mine = (process.env.SK_DATA ?? data) === "mine";
      const home = mine ? undefined : join(root, ".sk", "sample");
      const tools = openTools({ root, home });
      let sample; // written once, when something is asked
      const ready = () => {
        if (home) sample ??= Promise.resolve().then(() => (mkdirSync(home, { recursive: true }), runCli(["plugin", "sample", home], { root, quiet: true })));
        sample?.catch(() => (sample = undefined)); // again with the next call
        return sample;
      };
      server.httpServer?.once("close", tools.stop);
      server.watcher.add(join(root, "plugin.toml"));
      server.watcher.on("change", (path) => path.endsWith("plugin.toml") && server.ws.send({ type: "full-reload" }));

      const key = randomUUID(); // other pages in the same browser don't know it
      const send = (r, type, body) => void r.writeHead(200, { "content-type": `${type}; charset=utf-8`, "cache-control": "no-store" }).end(body);
      const pages = {
        "/_sk/v1.js": () => ["text/javascript", CHANNEL + own("generated/v1.js")],
        "/_sk/v1.css": () => ["text/css", own("generated/v1.css")],
        "/__sk/": () => ["text/html", own("preview/index.html").replace("{{key}}", key)],
        "/__sk/frame.js": () => ["text/javascript", own("preview/frame.js")],
        "/__sk/frame.css": () => ["text/css", own("preview/frame.css")],
        "/__sk/program.js": () => ["text/javascript", own("program.js")],
        "/__sk/plugin.json": () => ["application/json", JSON.stringify({ manifest: manifest(), needs: JSON.parse(own("generated/needs.json")), mine })],
      };
      server.middlewares.use((q, r, next) => {
        const path = q.url.split("?")[0];
        // the user's own scans are for nobody else in the network
        if (mine && path.startsWith("/__sk") && !fromHere(q.socket.remoteAddress)) return void r.writeHead(403, { "content-type": "text/plain" }).end("SK_DATA=mine: only on this computer");
        if (path === "/__sk") return void r.writeHead(302, { location: "/__sk/" }).end();
        if (path === "/__sk/tool" && q.method === "POST") {
          if (q.headers["x-sk"] !== key) return void r.writeHead(403).end();
          const gone = new AbortController();
          r.once("close", () => r.writableEnded || gone.abort());
          let body = "";
          q.setEncoding("utf8");
          q.on("data", (d) => (body += d)).on("end", async () => {
            try {
              const { name, args } = JSON.parse(body);
              await ready();
              send(r, "application/json", JSON.stringify({ ok: await tools.call(name, args, gone.signal) }));
            } catch (e) {
              if (!gone.signal.aborted) send(r, "application/json", JSON.stringify({ error: e.message }));
            }
          });
          return;
        }
        if (pages[path]) {
          try {
            return send(r, ...pages[path]());
          } catch (e) {
            return void r.writeHead(500, { "content-type": "text/plain; charset=utf-8" }).end(String(e.message));
          }
        }
        if (q.headers["sec-fetch-dest"] === "iframe") r.setHeader("content-security-policy", POLICY);
        next();
      });
      return () => {
        const { printUrls } = server;
        server.printUrls = () => {
          printUrls();
          server.config.logger.info(`  \u2192  SpaceKnife: ${mine ? "your own saved scans" : "a made-up disk (your own scans: SK_DATA=mine)"}`);
        };
      };
    },

    renderChunk: (code, chunk) => ({ code: withoutPaths(code, chunk.moduleIds, root), map: null }),
    outputOptions: (o) => ({
      ...o,
      sourcemapPathTransform(source, map) {
        const file = resolve(dirname(map), source);
        const outside = relative(root, file).startsWith("..") || isAbsolute(relative(root, file));
        const said = o.sourcemapPathTransform?.(source, map) ?? source;
        return outside ? shorten([file], root)(file) : said;
      },
    }),

    closeBundle() {
      if (!building || !existsSync(out)) return; // (a server that ends comes here too)
      const { page = {} } = manifest();
      // (that line is for editors, and leads nowhere from there)
      writeFileSync(join(out, "plugin.toml"), readFileSync(join(root, "plugin.toml"), "utf8").replace(/^#:schema.*\n/m, ""));
      for (const f of [page.icon, ...readdirSync(root).filter((n) => /^(README|LICENSE|CHANGELOG)/i.test(n))]) if (f && !existsSync(join(out, f))) cpSync(join(root, f), join(out, f));
    },
  };
}
