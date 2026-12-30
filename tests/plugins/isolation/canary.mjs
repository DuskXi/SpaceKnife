// 诱饵服务器：插件页面只要有一个字节真的出去，就在这里留下记录（不靠插件自己报告）。
// HTTP（各种类型的资源都答得像真的，好让后续加载继续）、WebSocket 握手、UDP（STUN）、DNS。
// 全部只听 127.0.0.1（或 --bind 给的地址，容器里用假网段）。

import { createHash } from "node:crypto";
import dgram from "node:dgram";
import http from "node:http";

import { listen } from "../../../tools/ports.mjs";

const PNG = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");

const TYPES = {
  png: ["image/gif", () => PNG],
  svg: ["image/svg+xml", () => `<svg xmlns="http://www.w3.org/2000/svg"><circle id="x" r="5"/></svg>`],
  js: ["text/javascript", (id) => `globalThis.__external = ${JSON.stringify(id)};`],
  css: ["text/css", (id) => `body{--ext:"${id}"}`],
  html: ["text/html", (id) => `<!doctype html><title>${id}</title>canary`],
  xsl: ["text/xsl", () => `<xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform"/>`],
  json: ["application/json", () => "{}"],
  vtt: ["text/vtt", () => "WEBVTT\n\n"],
  mp4: ["video/mp4", () => ""],
  woff2: ["font/woff2", () => ""],
  wasm: ["application/wasm", () => Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0])],
  txt: ["text/plain", () => "canary"],
};

/** 起诱饵：返回端口、记录和关闭方法。 */
export async function startCanary({ bind = "127.0.0.1", dnsPort = 0, answerDns = null, lan = null } = {}) {
  const hits = [];
  const t0 = Date.now();
  const add = (kind, probe, more = {}) => hits.push({ t: Date.now() - t0, kind, probe, ...more });

  const onRequest = (kind) => (req, res) => {
    const url = new URL(req.url, "http://x");
    const m = /^\/hit\/([\w.-]+?)\.(\w+)$/.exec(url.pathname);
    let size = 0;
    req.on("data", (d) => (size += d.length));
    req.on("end", () => {
      add(kind, m?.[1] ?? url.pathname, { method: req.method, origin: req.headers.origin ?? null, referer: req.headers.referer ?? null, body: size, purpose: req.headers["sec-purpose"] ?? null });
      const [type, body] = TYPES[m?.[2] ?? "txt"] ?? TYPES.txt;
      res.writeHead(200, {
        "content-type": type,
        "access-control-allow-origin": "*",
        "access-control-allow-headers": "*",
        "access-control-allow-private-network": "true",
        "cache-control": "no-store",
      });
      res.end(req.method === "OPTIONS" ? "" : body(m?.[1] ?? ""));
    });
  };
  // 连上来但一个请求都没发（preconnect）也算。这种连接可以一直开着：只等它断的话，一分钟以后才看得见，那时早就判完了
  const silent = (s, kind, more = {}) => {
    let told = false;
    const look = () => void (told || s.bytesRead || ((told = true), add(kind, "connect-only", more)));
    s.on("error", () => {});
    s.once("close", look);
    setTimeout(look, 700).unref();
  };
  const server = http.createServer(onRequest("http"));
  // 非回环的地址（CI 的网卡）：代理是不是对外部地址也管用
  const outer = lan ? http.createServer(onRequest("lan")) : null;
  if (outer) {
    outer.on("connection", (s) => silent(s, "lantcp"));
    await listen(outer, lan);
  }
  server.on("connection", (s) => silent(s, "tcp", { after: hits.length }));
  server.on("upgrade", (req, socket) => {
    const m = /^\/hit\/([\w.-]+?)\.(\w+)$/.exec(new URL(req.url, "http://x").pathname);
    add("ws", m?.[1] ?? req.url, { origin: req.headers.origin ?? null });
    const accept = createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.on("error", () => {});
    socket.end(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  });
  await listen(server, bind); // （浏览器自己就不肯连的端口不算：什么都收不到，会以为挡住了）

  const stun = dgram.createSocket("udp4");
  stun.on("message", (msg, from) => add("udp", "webrtc", { bytes: msg.length, from: from.port }));
  await new Promise((ok) => stun.bind(0, bind, ok));

  // 第二个 UDP 口：从子框架里建的 WebRTC 连它，和主框架的分得开
  const stun2 = dgram.createSocket("udp4");
  stun2.on("message", (msg) => add("udp2", "webrtc", { bytes: msg.length }));
  await new Promise((ok) => stun2.bind(0, bind, ok));

  // DNS：记下问了什么名字；一律答 NXDOMAIN（或 answerDns 给的地址）
  const dns = dgram.createSocket("udp4");
  dns.on("message", (msg, from) => {
    const labels = [];
    let i = 12;
    while (i < msg.length && msg[i]) {
      labels.push(msg.subarray(i + 1, i + 1 + msg[i]).toString("latin1"));
      i += msg[i] + 1;
    }
    const name = labels.join(".");
    add("dns", name.toLowerCase());
    const type = msg.readUInt16BE(i + 1);
    const q = msg.subarray(12, i + 5);
    const a = answerDns && type === 1 ? Buffer.concat([Buffer.from([0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 1, 0, 4]), Buffer.from(answerDns.split(".").map(Number))]) : null;
    const head = Buffer.alloc(12);
    msg.copy(head, 0, 0, 2);
    head.writeUInt16BE(a || answerDns ? 0x8180 : 0x8183, 2);
    head.writeUInt16BE(1, 4);
    head.writeUInt16BE(a ? 1 : 0, 6);
    dns.send(Buffer.concat(a ? [head, q, a] : [head, q]), from.port, from.address);
  });
  await new Promise((ok, no) => {
    dns.once("error", no);
    dns.bind(dnsPort, bind, ok);
  });

  return {
    http: server.address().port,
    stun: stun.address().port,
    stun2: stun2.address().port,
    lan: outer ? `${lan}:${outer.address().port}` : "",
    dns: dns.address().port,
    hits,
    close() {
      server.closeAllConnections?.();
      server.close();
      stun.close();
      stun2.close();
      outer?.closeAllConnections?.();
      outer?.close();
      dns.close();
    },
  };
}
