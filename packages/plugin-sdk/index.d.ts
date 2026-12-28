// What a plugin's page is written against. `sk` is a global: SpaceKnife puts it into every plugin's page.
//
//   /// <reference types="@spaceknife/plugin" />     (or "types" in tsconfig.json)
//   const { items } = await sk.tools.call("list_children", { scan_id });
//
// The tools come from the program's own types (generated/tools.d.ts). This file is held against the
// program's v1.js by tests/tsconfig.json, so neither can have something the other hasn't.

import type { Permission, ShowArgs, Shown, Tools } from "./generated/tools.js";

export type * from "./generated/tools.js";

export type ToolName = keyof Tools;
/** What a tool takes. */
export type ArgsOf<N extends ToolName> = Tools[N]["args"];
/** What a tool answers. */
export type AnswerOf<N extends ToolName> = Tools[N]["answer"];

/** Why a call failed (`error.code`). */
export type ErrorCode =
  /** the plugin hasn't asked for the permission, or the user has switched it off */
  | "PERMISSION_DENIED"
  /** too much at once, or the user is being asked something: again in a moment */
  | "BUSY"
  /** it didn't work; `message` says why, in English and for you, not for the user */
  | "FAILED"
  | "BAD_REQUEST"
  /** an answer or a message can have 1 MB */
  | "TOO_LARGE"
  /** there is no such tool or call */
  | "UNKNOWN"
  /** the user was asked and said no: don't ask again by yourself */
  | "DECLINED"
  /** the user is busy with something else in the window */
  | "NOT_NOW"
  | "CANCELLED"
  /** the user hasn't entered the address or key yet: `sk.endpoints.ask`, `sk.secrets.ask` */
  | "NOT_CONFIGURED"
  | "NET_FAILED"
  /** `sk.store` is full */
  | "QUOTA";

export interface SkError extends Error {
  code: ErrorCode;
}

/** For everything that can be given up: the call ends, here and in the program. */
export interface Stoppable {
  signal?: AbortSignal;
}

export interface Context {
  /** `en`, `zh-CN` … */
  language: string;
  theme: "light" | "dark";
  plugin: { id: string; version: string };
  app: { version: string };
  /** What the user looks at. Null when no scan is open, or without `scan.read` */
  scan: {
    scan_id: string;
    /** The folder that fills the picture */
    folder: string;
    selected: string[];
    filter: string;
    filter_syntax: string;
  } | null;
}

export type SettingValue = string | number | boolean;
/** The settings of your plugin.toml, by their keys. */
export type Settings = Record<string, SettingValue>;

export interface Events {
  /** Now, and whenever it changes. */
  context: Context;
  /** Now, and whenever the user changes one. */
  settings: Settings;
  /** The user chose one of your commands; also the one that opened the page. */
  command: { id: string };
  /** The user pressed the button that `sk.busy.set({ stop: true })` shows. */
  stop: undefined;
}

export interface Busy {
  /** What the page is at. Without dots at its end */
  text: string;
  /** Where it is just now */
  detail?: string;
  done?: number;
  /** Only when you know it; nobody is helped by a guess */
  total?: number;
  /** The user can stop it: that comes as the event `stop` */
  stop?: boolean;
  /** `icon`: only a dot at the plugin's icon */
  show?: "bar" | "icon";
}

export interface NetRequest extends Stoppable {
  /** The `id` of one of the `[[endpoints]]` */
  endpoint: string;
  path?: string;
  method?: string;
  headers?: Record<string, string>;
  /** Anything but a string is sent as JSON */
  body?: unknown;
}

export interface NetAnswer {
  status: number;
  ok: boolean;
  headers: Iterable<[string, string]> & { get(name: string): string | null; has(name: string): boolean };
  /** The text, piece by piece as it comes */
  body: AsyncIterable<string>;
  text(): Promise<string>;
  json(): Promise<any>;
}

/** Things to light up in the picture, while the pointer is on them here. One of the three. */
export type Hover = { scan_id?: string; color?: string } & ({ paths: string[]; filter?: string } | { class_id: string } | { filter: string } | { special: string });
export interface Hovered {
  shown: number;
  why?: string;
  nearest?: number;
  outside?: number;
  missing?: number;
  size_on_disk?: number;
  in_view?: number;
}

export interface Sk {
  readonly api: 1;
  readonly SkError: new (code: ErrorCode, message: string) => SkError;
  /** Whether this SpaceKnife has something: `sk.has("net.fetch")`. */
  has(name: string): boolean;
  /** Calls `f` with every `event`; the answer ends that. */
  on<E extends keyof Events>(event: E, f: (data: Events[E]) => void): () => void;
  context(): Promise<Context>;
  readonly tools: {
    /** Those your permissions allow now, as a model's function calls describe them. */
    list(): Promise<{ name: ToolName; title: string; description: string; input_schema: Record<string, unknown>; read_only: boolean }[]>;
    /** Don't call one for every folder in a loop: `survey` answers for all of them at once. */
    call<N extends ToolName>(name: N, args?: ArgsOf<N>, how?: Stoppable): Promise<AnswerOf<N>>;
  };
  readonly view: {
    /** Goes to a file or folder in the picture. */
    reveal(what: { scan_id: string; path: string }): Promise<unknown>;
    /** Changes what the user sees (needs `view.control`). */
    show(what?: ShowArgs): Promise<Shown>;
    /** Lights things up in the picture; null when the pointer leaves. */
    hover(what?: Hover | null): Promise<Hovered>;
  };
  readonly net: { fetch(request: NetRequest): Promise<NetAnswer> };
  readonly endpoints: {
    get(id: string): Promise<{ host: string; reach: string } | null>;
    /** Opens the settings where the user enters it. */
    ask(id: string): Promise<unknown>;
  };
  readonly secrets: {
    /** Whether there is one. Nothing gives you the key itself. */
    has(id: string): Promise<boolean>;
    ask(id: string): Promise<unknown>;
  };
  /** What the plugin keeps from one time to the next: 16 MB of JSON. */
  readonly store: {
    get<T = any>(key: string): Promise<T | undefined>;
    set(key: string, value: unknown): Promise<unknown>;
    delete(key: string): Promise<unknown>;
    keys(): Promise<string[]>;
  };
  readonly settings: { get(): Promise<Settings> };
  readonly files: {
    /** The user chooses where. False: they didn't. */
    save(file: { name: string; text: string }): Promise<boolean>;
  };
  toast(text: string): Promise<unknown>;
  readonly busy: { set(what: Busy): void; done(): void };
  /** There is something to see: for a page with `waits = true` in plugin.toml. */
  ready(): void;
}

/** Tells SpaceKnife what the page is working on, from the first moment to the last. */
export interface Teller {
  /** SpaceKnife shows it. False: an older one, show something yourself */
  readonly drawn: boolean;
  /** Does `work`; its `signal` ends when the user presses the button to stop. */
  during<T>(first: Busy, work: (job: Job) => Promise<T>): Promise<T>;
}
export interface Job {
  signal: AbortSignal;
  stop(): void;
  /** What is left out is as it was at first. */
  say(now: Partial<Busy>): void;
}
export function teller(sk: Sk): Teller;

/** All pages of a survey: goes on until every table has all of its rows. */
export function survey(sk: Sk, question: ArgsOf<"survey">, how?: Stoppable): Promise<AnswerOf<"survey">>;

/** `1.5 GB`, as SpaceKnife writes it, for sums of your own; answers often have it already
 *  (`size_on_disk_text`). */
export function size(bytes: number, base?: 1000 | 1024): string;

export type { Permission };

declare global {
  /** SpaceKnife's interface. */
  const sk: Sk;
}
