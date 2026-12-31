// The host API the interface calls as `window.sk`: in the Tauri shell lib/tauriHost.ts implements it
// with Tauri commands (src-tauri/src/commands.rs), in the Electron shell lib/electronHost.ts with the
// IPC channels of apps/electron-shell; in a browser, shim.ts. lib/installHost.ts picks one.

import type { InstallHow } from "./install";
import type { ThemeSetting } from "./theme";

export interface BackendInfo {
  url: string;
  token: string;
  pid: number;
}

export type BackendState =
  | { state: "starting" }
  | { state: "ready"; info: BackendInfo }
  | { state: "failed"; message: string }
  | { state: "exited"; code: number | null }
  /** the shell stops it now, for an update that closes the window next: its end is no failure
   * (state/updating.ts). "starting" follows when the update could not start after all */
  | { state: "updating" };

export interface FileDialogOptions {
  title: string;
  filters: { name: string; extensions: string[] }[];
}

/** Browser mode: the computer the files are on (headless mode's /sk/info, main/headless-server.ts). */
export interface RemoteInfo {
  /** its name, shown in the title bar and next to deleting */
  hostname: string;
  /** the user's home folder there: where a typed path starts */
  home: string;
  /** reached over HTTPS */
  secure: boolean;
}

/** Where a plugin's view lies in the window, CSS pixels. */
export interface ViewPlace {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SkApi {
  /** the platform of the computer the files are on (the server's in browser mode, not the browser's) */
  platform: "win32" | "darwin" | "linux";
  version: string;
  /** "app": SpaceKnife's own window. "browser": a browser tab served by headless mode (--headless,
   *  --listen): no window buttons, file dialogs, file manager, terminal or update install there. */
  host: "app" | "browser";
  /** browser mode: the computer the files are on; null in the app */
  remote: RemoteInfo | null;
  /** started by 「无缝更新」: the window says once that the update is done */
  justUpdated: boolean;
  /** the shell the window runs in, for 「关于与更新」: "Tauri" or "Electron" with its version, and its
   *  web view ("" where unknown, e.g. browser mode) */
  versions: { runtime: string; runtimeVersion: string; webview: string };
  backend(): Promise<BackendState>;
  /** The interface language changed (M7.5): the main process's own texts follow. */
  setLanguage(lang: "zh-CN" | "en"): void;
  /** The theme setting (W7 外观 · 主题): the window's background, Electron's own UI and the page's
   *  prefers-color-scheme follow, and the next start opens in it. Nothing in browser mode. */
  setTheme(theme: ThemeSetting): void;
  onBackend(cb: (state: BackendState) => void): () => void;
  window: {
    minimize(): void;
    toggleMaximize(): void;
    close(): void;
    isMaximized(): Promise<boolean>;
    /** Ask for attention: taskbar flash / dock bounce / urgency hint (W7 常规 · 扫描结束提醒). */
    flash(): void;
    onMaximized(cb: (maximized: boolean) => void): () => void;
  };
  shell: {
    showItemInFolder(path: string): void;
    openPath(path: string): Promise<string>;
    openTerminal(dir: string): void;
    copyText(text: string): void;
    /** macOS: System Settings › Privacy & Security › Full Disk Access (nothing elsewhere). */
    openFullDiskAccess(): void;
    /** Open a page of this project on GitHub (a release page) in the browser; other URLs are refused. */
    openExternal(url: string): void;
  };
  update: {
    /** One of the update card's two buttons (shared/install.ts installStep): 「无缝更新」 puts the
     * version in place and starts it again; the classic way opens the installer, disk image or package
     * and quits (or shows the file in its folder). Only a file in the backend's updates folder named
     * like a release asset; "" when under way, else why not. Only ever after a click. */
    install(path: string, how: InstallHow): Promise<string>;
  };
  dialog: {
    /** Pick a snapshot file (UI-W1-45, W4 「打开快照文件…」); null when cancelled. */
    openSnapshot(): Promise<string | null>;
    /** Pick one or more folders (UI-W1-26 「浏览…」); [] when cancelled. The dialog's title says what
     *  they are for; without one, folders to scan. */
    openFolders(title?: string): Promise<string[]>;
    /** Pick one file to read (settings import, SpaceSniffer configuration); null when cancelled. */
    openFile(options: FileDialogOptions): Promise<string | null>;
    /** Choose where to write a file (export, settings export); null when cancelled. */
    saveFile(options: FileDialogOptions & { defaultName: string }): Promise<string | null>;
  };
  /** Plugins' own web views (docs/plugins.md, section 2.1): one at a time, laid over the page. null
   *  where there is no shell to make them (a browser tab). */
  plugins: {
    /** The plugins page is open: the shell tells the backend whether the system has a sandbox for the
     *  pages (PluginList.no_sandbox). */
    prepare(): void;
    /** nobody is waiting: tries now whether a plugin's page is kept in, out of sight in `place`, so that
     * the first one opened doesn't have to wait for that. `ended`: not tried here, and the last time a
     * plugin was opened the program ended */
    warm(place: { x: number; y: number; width: number; height: number }): Promise<string>;
    /** Makes the view of an installed plugin and loads its page; its id. Rejects with why not. */
    open(id: string, place: ViewPlace, background: string): Promise<string>;
    /** Closes a view; `hung`: the user stopped it because it did not answer. */
    close(view: string, hung: boolean): void;
    place(place: ViewPlace, visible: boolean): void;
    /** Gives the keyboard to the plugin's view (true) or back to the page; when the user is in another
     *  window, for when they come back. Never brings the window to the front. */
    focus(plugin: boolean): void;
    /** What the view shows now, as a still picture (a data: address): it lies in the view's place
     *  while something of the window's is over it. "" when there is none in time. */
    picture(): Promise<string>;
    /** whether the window is the one the user works in now */
    inFront(): Promise<boolean>;
  } | null;
  files: {
    /** Absolute path of a file or folder dropped on the window ('' when unknown: a Tauri webview's
     *  File objects carry no path, use onDropPaths there; browser mode). */
    pathOf(file: File): string;
    /** Files and folders dropped on the window, with their absolute paths (the app: Tauri's drag-drop
     *  event, or the page's drop event and pathOf in Electron; nothing in browser mode). Returns the unsubscribe. */
    onDropPaths(cb: (paths: string[]) => void): () => void;
    /** Files are being dragged over the window (true: entered or moving over it; false: left it or
     *  were dropped), for the start page's drop overlay (the app: Tauri's drag-drop events, the page's drag events
     *  in Electron; nothing in browser mode, where the page's own dragover / dragleave do it). Returns the unsubscribe. */
    onDragState(cb: (over: boolean) => void): () => void;
  };
}

declare global {
  interface Window {
    sk: SkApi;
  }
}
