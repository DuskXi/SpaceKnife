// The conversations, in the plugin's store: a list (`chats`), and each one's messages in pieces of
// whole messages (`chat/<id>/<n>`), since the program takes at most 1 MB at once. Only pieces that
// changed are written.

import { answerMessage, cutShort, newId } from "./messages.js";
import { bytesOf } from "./request.js";

const LIST = "chats";
const PIECE = 200_000; // bytes
const key = (id, n) => `chat/${id}/${n}`;

export const chats = {
  /** `{ id, title, named, created, updated, pieces, bytes }`, the last one used first */
  list: [],
  /** id → what its pieces were when last written */
  written: new Map(),

  async load() {
    this.list = (await sk.store.get(LIST)) ?? [];
  },

  /** A new conversation; it is kept once something is in it. */
  make: () => ({ id: newId(), title: "", named: false, created: Date.now(), summary: null, messages: [] }),

  /** @param progress is told how many of its pieces are read, and of how many */
  async open(id, progress = () => undefined) {
    const e = this.list.find((x) => x.id === id);
    if (!e) return null;
    const chat = { id, title: e.title, named: e.named, created: e.created, summary: null, messages: [] };
    const pieces = [];
    for (let n = 0; n < e.pieces; n++) {
      progress(n, e.pieces);
      const p = await sk.store.get(key(id, n));
      pieces.push(p ? JSON.stringify(p) : "");
      if (n === 0) Object.assign(chat, { summary: p?.summary ?? null, used: p?.used, to: p?.to, spent: p?.spent });
      chat.messages.push(...(p?.messages ?? []));
    }
    this.written.set(id, pieces);
    for (const m of chat.messages) {
      // the program was closed in the middle of it
      if (m.role === "assistant" && m.stop === "") m.stop = "cut";
      delete m.waiting;
      delete m.loading;
      delete m.typed;
      if (m.state) {
        if (!m.text) Object.assign(m, cutShort(m.name, m.state));
        delete m.state;
      }
    }
    // closed before anything of the answer was stored: a place that says so, and to ask again from
    if (chat.messages.length && chat.messages.at(-1).role !== "assistant") chat.messages.push({ ...answerMessage({ service: "", model: "" }), stop: "cut" });
    return chat;
  },

  /** Writes what changed. Fails with the store's error when it is full; nothing is lost then, the
   *  conversation goes on in memory. */
  async save(chat) {
    if (!chat.messages.length) return;
    const pieces = [[]];
    let size = 0;
    for (const m of chat.messages) {
      const n = bytesOf(JSON.stringify(m));
      if (size && size + n > PIECE) {
        pieces.push([]);
        size = 0;
      }
      pieces.at(-1).push(m);
      size += n;
    }
    const old = this.written.get(chat.id) ?? [];
    const now = pieces.map((messages, n) => JSON.stringify({ ...(n === 0 && { summary: chat.summary, used: chat.used, to: chat.to, spent: chat.spent }), messages }));
    this.written.set(chat.id, now);
    try {
      for (let n = 0; n < now.length; n++) if (now[n] !== old[n]) await sk.store.set(key(chat.id, n), JSON.parse(now[n]));
      const e = { id: chat.id, title: chat.title, named: chat.named, created: chat.created, updated: Date.now(), pieces: now.length, bytes: now.reduce((n, t) => n + bytesOf(t), 0) };
      this.list = [e, ...this.list.filter((x) => x.id !== chat.id)];
      await sk.store.set(LIST, this.list);
    } catch (e) {
      this.written.set(chat.id, old);
      throw e;
    }
    for (let n = now.length; n < old.length; n++) await sk.store.delete(key(chat.id, n));
  },

  async rename(id, title) {
    const e = this.list.find((x) => x.id === id);
    if (!e) return;
    Object.assign(e, { title, named: true });
    await sk.store.set(LIST, this.list);
  },

  async remove(id) {
    const e = this.list.find((x) => x.id === id);
    if (!e) return;
    this.list = this.list.filter((x) => x.id !== id);
    this.written.delete(id);
    // what was said first, should the panel be closed in the middle of this
    for (let n = 0; n < e.pieces; n++) await sk.store.delete(key(id, n));
    await sk.store.set(LIST, this.list);
  },

  async clear() {
    this.list = [];
    this.written.clear();
    await this.sweep();
    await sk.store.set(LIST, []);
  },

  /** Deletes pieces that belong to no conversation (the program was closed while deleting). */
  async sweep() {
    const pieces = new Map(this.list.map((e) => [e.id, e.pieces]));
    for (const k of await sk.store.keys()) {
      const m = /^chat\/([^/]+)\/(\d+)$/.exec(k);
      if (m && !(Number(m[2]) < (pieces.get(m[1]) ?? 0))) await sk.store.delete(k);
    }
  },

  bytes() {
    return this.list.reduce((n, e) => n + e.bytes, 0);
  },
};

/** What a conversation is called until the user names it: the start of its first question. */
export function titleOf(text) {
  const line = text.trim().split("\n")[0].replace(/\s+/g, " ");
  return line.length > 40 ? `${line.slice(0, 39)}…` : line;
}
