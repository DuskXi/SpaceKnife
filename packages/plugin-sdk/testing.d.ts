// For tests: `sk` with answers of your own.
import type { AnswerOf, ArgsOf, Busy, Context, Permission, Quote, SettingValue, Sk, SkError, ToolName } from "./index.js";

/** An answer, or what makes one of what was asked. A mistyped field is an error here as well. */
export type Answers = { [N in ToolName]?: AnswerOf<N> | ((args: ArgsOf<N>, signal: AbortSignal) => AnswerOf<N> | Promise<AnswerOf<N>>) };

export interface Options {
  answers?: Answers;
  /** What the user looks at: the id of a scan is enough. Default: "scan-1"; null: nothing is open */
  scan?: Partial<NonNullable<Context["scan"]>> | null;
  language?: string;
  theme?: Context["theme"];
  /** Default: those of your plugin.toml, so that one you forgot to ask for is missing here too */
  permissions?: Permission[];
  /** Over the defaults of your plugin.toml. */
  settings?: Record<string, SettingValue>;
  /** Ids of the secrets the user has entered. */
  secrets?: string[];
  /** Ids of endpoints, and where they are. */
  endpoints?: Record<string, string>;
  store?: Record<string, unknown>;
}

export type Happening =
  | { tool: ToolName; args: any }
  | { reveal: { scan_id: string; path: string } }
  | { hover: unknown }
  | { busy: (Busy & { bar: boolean }) | null }
  | { file: { name: string; text: string } }
  | { toast: string }
  | { ask: string }
  | { ready: true };

export interface Stand {
  sk: Sk;
  /** What the page has done, in order. */
  happened: Happening[];
  /** The tools that were called, by name. */
  called(name?: ToolName): { tool: ToolName; args: any }[];
  /** The user looks at something else, or changes the theme or the language. */
  change(more: Partial<Context>): void;
  /** The user changes a setting. */
  set(key: string, value: SettingValue): void;
  /** The user chooses one of your commands. */
  command(id: string): void;
  /** The user points your plugin to something in the window. */
  quote(what: Quote): void;
  /** The user presses the button to stop. */
  stop(): void;
  allow(permission: Permission): void;
  deny(permission: Permission): void;
  /** Takes `sk` away again. */
  close(): void;
}

/** Puts `sk` into the page of the test: the program's own v1.js, with this stand-in below it. */
export function standIn(options?: Options): Stand;
/** An error as the program answers it: `answers: { find: () => { throw failure("BUSY", "…"); } }`. */
export function failure(code: SkError["code"], message: string): SkError;
