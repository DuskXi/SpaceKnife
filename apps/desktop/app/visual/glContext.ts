// The one WebGL2 context of a view host: made once per canvas, lent to every component instance
// drawing into it (programs and renderers cached by key), and given back when the host goes away,
// so split panes and tab switches do not pile up contexts until Chromium drops the oldest.

// no depth or stencil buffer: nothing tests depth or stencil (they cost 4–5 B a pixel, ~40 MB in a
// maximized 4K window)
export const ATTRIBUTES: WebGLContextAttributes = { premultipliedAlpha: true, antialias: false, alpha: false, depth: false, stencil: false };

/** `none`: there is no context to be had; `lost`: it went away and didn't come back; `broken`: the
 *  graphics driver doesn't take a program. */
export type Trouble = "none" | "lost" | "broken";

/** Why there is no picture. The host says it in the picture's place (components/visual/NoPicture.vue);
 *  `message` is what the browser or the driver says. */
export class GlError extends Error {
  constructor(readonly how: Trouble, message: string) {
    super(message);
  }
}

/** The canvas's WebGL2 context: the one it has, or a new one. The one place that asks for one, so
 *  that whatever draws says why when there is none (Linux without a graphics card: Chromium no
 *  longer draws WebGL in software there). */
export function webgl2(canvas: HTMLCanvasElement, attributes: WebGLContextAttributes = ATTRIBUTES): WebGL2RenderingContext {
  let why = "";
  const said = (e: Event) => (why = (e as WebGLContextEvent).statusMessage);
  canvas.addEventListener("webglcontextcreationerror", said);
  try {
    const gl = canvas.getContext("webgl2", attributes);
    if (gl) return gl;
  } finally {
    canvas.removeEventListener("webglcontextcreationerror", said);
  }
  throw new GlError("none", why || "WebGL2 is not available");
}

// A context can be lost at any moment, before anything was made in it as well. Then it does nothing,
// and gives null for whatever is asked to be made (WebKit; elsewhere it may be an object that is good
// for nothing), whatever TypeScript's types say. Nearly every call takes that null; those that have to
// have an object throw, and nobody waits for that: they are made here only.

/** A program of two shaders; null in a lost context, where nothing is drawn with it: it is made again
 *  when that is back. */
export function link(gl: WebGL2RenderingContext, vs: string, fs: string): WebGLProgram | null {
  const nothing = (what: string): null => {
    if (gl.isContextLost()) return null;
    throw new GlError("broken", what);
  };
  const program: WebGLProgram | null = gl.createProgram() ?? null;
  if (!program) return nothing("there is no shader program to be had");
  const shaders: WebGLShader[] = [];
  for (const [type, text] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]] as const) {
    const s = gl.createShader(type);
    if (!s) return nothing("there is no shader to be had");
    gl.shaderSource(s, text);
    gl.compileShader(s);
    gl.attachShader(program, s);
    shaders.push(s);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const said = [...shaders.map((s) => gl.getShaderInfoLog(s)), gl.getProgramInfoLog(program)];
    return nothing(said.filter(Boolean).join("\n") || "a shader program doesn't link");
  }
  for (const s of shaders) gl.deleteShader(s);
  return gl.isContextLost() ? null : program;
}

/** Where a program takes `name`; null (which nothing is set by) without one, or when it doesn't. */
export function uniform(gl: WebGL2RenderingContext, program: WebGLProgram | null, name: string): WebGLUniformLocation | null {
  return program && gl.getUniformLocation(program, name);
}

/** A context that went away is back within moments, when the driver was only started again. */
export const BACK_WITHIN_MS = 5000;

export interface ContextWatch {
  /** Looks whether it is lost: that may have been told before anybody listened, or never. */
  look(): void;
  stop(): void;
}

/** Asks for a lost context back. `lost`: it went; `back`: it is there again, and everything has to be
 *  made anew; `gone`: it hasn't come (`back` may still be called, later). One that comes and goes is
 *  waited for since the first time it went, or nobody would ever hear of it. The time a window is
 *  hidden doesn't count: the host gives the context up itself then. */
export function watchContext(canvas: HTMLCanvasElement, on: { isLost(): boolean; lost(): void; back(): void; gone(): void }): ContextWatch {
  let away = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wait = () => {
    if (!away || timer !== undefined || document.hidden) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (away) on.gone();
    }, BACK_WITHIN_MS);
  };
  const look = () => {
    if (away || !on.isLost()) return;
    away = true;
    on.lost();
    wait();
  };
  const lost = (e: Event) => {
    e.preventDefault(); // or it never comes back
    if (away) return;
    away = true;
    on.lost();
    wait();
  };
  const back = () => {
    if (on.isLost()) return; // gone again before this was told: that is told, too
    away = false;
    on.back();
    look(); // (it may have gone while everything was made)
  };
  const seen = () => {
    clearTimeout(timer);
    timer = undefined;
    wait();
  };
  canvas.addEventListener("webglcontextlost", lost);
  canvas.addEventListener("webglcontextrestored", back);
  document.addEventListener("visibilitychange", seen);
  return {
    look,
    stop() {
      clearTimeout(timer);
      canvas.removeEventListener("webglcontextlost", lost);
      canvas.removeEventListener("webglcontextrestored", back);
      document.removeEventListener("visibilitychange", seen);
    },
  };
}

export class GlContext {
  readonly gl: WebGL2RenderingContext;
  private readonly objects = new Map<string, unknown>();
  private releasing: ReturnType<typeof setTimeout> | null = null;
  released = false;

  constructor(readonly canvas: HTMLCanvasElement) {
    // the components' renderers ask the canvas again: they get this same context
    this.gl = webgl2(canvas);
  }

  /** One object per key in this context: made on first use, made again after a lost context. */
  shared<T>(key: string, make: () => T): T {
    if (!this.objects.has(key)) this.objects.set(key, make());
    return this.objects.get(key) as T;
  }

  get lost(): boolean {
    return this.gl.isContextLost();
  }

  /** Start a display frame: clear to the ground colour (the clear ignores the viewport) and blend
   * premultiplied colours; each component then makes its own program current. */
  begin(width: number, height: number, ground: readonly [number, number, number]): void {
    const gl = this.gl;
    gl.viewport(0, 0, width, height);
    gl.clearColor(ground[0], ground[1], ground[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  /** The context came back after a loss: what was made in the old one is gone. */
  restored(): void {
    this.objects.clear();
  }

  /** Give the context back once the current task is over, unless the canvas takes it again first
   * (React StrictMode mounts, unmounts and mounts again at once). */
  release(): void {
    if (this.releasing) return;
    this.releasing = setTimeout(() => {
      this.releasing = null;
      this.released = true;
      live.delete(this.canvas);
      this.objects.clear();
      this.gl.getExtension("WEBGL_lose_context")?.loseContext();
    }, 0);
  }

  /** Keep the context after all (a release is pending). */
  keep(): void {
    if (this.releasing) clearTimeout(this.releasing);
    this.releasing = null;
  }
}

const live = new WeakMap<HTMLCanvasElement, GlContext>();

/** The canvas's context: the one it already has (a release pending is called off), or a new one. */
export function acquireGl(canvas: HTMLCanvasElement): GlContext {
  const had = live.get(canvas);
  if (had && !had.released) {
    had.keep();
    return had;
  }
  const made = new GlContext(canvas);
  live.set(canvas, made);
  return made;
}
