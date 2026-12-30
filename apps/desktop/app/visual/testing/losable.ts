// A WebGL2 context for the tests that can go away, and then does what WebKit's does: whatever is made
// or asked for is null, and a null where an object has to be is a mistake of the caller's.

/** What takes no null, lost or not, and what it wants to have there. Everything else takes one. */
const NEEDS: Record<string, readonly string[]> = {
  shaderSource: ["WebGLShader"],
  compileShader: ["WebGLShader"],
  getShaderParameter: ["WebGLShader"],
  getShaderInfoLog: ["WebGLShader"],
  attachShader: ["WebGLProgram", "WebGLShader"],
  linkProgram: ["WebGLProgram"],
  getProgramParameter: ["WebGLProgram"],
  getProgramInfoLog: ["WebGLProgram"],
  getUniformLocation: ["WebGLProgram"],
  getAttribLocation: ["WebGLProgram"],
  getSyncParameter: ["WebGLSync"],
};

export interface Losable {
  gl: WebGL2RenderingContext;
  lost: boolean;
  /** it goes away by itself after so many more calls */
  after: number;
  /** the names of the calls that did something */
  done: string[];
}

/** `own`: answers of the test's own, by the call's name. */
export function losable(own: Record<string, (...args: never[]) => unknown> = {}): Losable {
  const answers: Record<string, (...args: never[]) => unknown> = {
    getProgramParameter: () => true,
    getShaderInfoLog: () => "",
    getProgramInfoLog: () => "",
    getSyncParameter: () => 1,
    getExtension: () => ({ loseContext: () => undefined, restoreContext: () => undefined }),
    ...own,
  };
  const call = (name: string, args: unknown[]): unknown => {
    if (name === "isContextLost") return c.lost;
    if (c.after-- <= 0) c.lost = true;
    NEEDS[name]?.forEach((type, i) => {
      if (args[i] === null || args[i] === undefined) throw new TypeError(`Argument ${i + 1} to WebGL2RenderingContext.${name} must be an instance of ${type}`);
    });
    if (c.lost) return null;
    c.done.push(name);
    return name in answers ? answers[name]!(...(args as never[])) : {};
  };
  const c: Losable = {
    lost: false,
    after: Infinity,
    done: [],
    gl: new Proxy({}, { get: (_t, k) => (typeof k !== "string" ? undefined : k === k.toUpperCase() ? 1 : (...args: unknown[]) => call(k, args)) }) as WebGL2RenderingContext,
  };
  return c;
}
