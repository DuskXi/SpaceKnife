// The layer that what is lit is drawn on (lit.ts): a WebGL canvas between the blocks and their
// labels, only as large as what is lit, drawn once per change. Coming and going is its opacity and
// that of the veil under it (Host.vue), which the compositor does alone. Measured on an integrated
// GPU at 4K, one 2D canvas of the picture's size costs 5 ms each time something is laid on it, and
// a glow or a path of many blocks 20 to 35: this draws all of it in one or two calls.
//
// One canvas for as long as things are lit, that only grows; without them for a while it is given
// back. Nothing is drawn while the GPU still has the last one to do (`busy`): of the rows a pointer
// runs over, those in between are left out instead of queueing up.

import { palette } from "@/lib/theme";
import { rgba } from "@/treemap/paint";

import type { Space } from "./cells";
import { type ContextWatch, GlError, link, uniform, watchContext, webgl2 } from "./glContext";
import { Shape, Shapes, STRIDE } from "./lit";
import type { Box } from "./types";

/** The light marks' bands: a band with the gap after it, CSS px, and their slope. Wide, soft and
 *  nearly level: free and unknown space, folders waiting for the scan and a plugin's estimates have
 *  narrow stripes at 45°. (Quite level they would run into the seams between small blocks.) */
export const BANDS = { period: 24, angle: -0.35, soft: 2.5 };
/** They are laid on at this. */
export const BAND = 0.45;
/** The canvas grows in steps of this many px. */
const STEP = 256;
/** Steps along a sector. */
const STEPS = 48;

const HEAD = `#version 300 es
precision highp float;
`;
const IN = `layout(location=1) in vec4 a_cell;
layout(location=2) in vec4 a_color;
layout(location=3) in vec4 a_extra;
layout(location=4) in vec4 a_shape;
uniform vec4 u_view;                 // origin and size of the canvas in the picture, px
flat out vec4 v_cell;
flat out vec4 v_color;
flat out vec4 v_extra;
flat out vec4 v_shape;
out vec2 v_p;
void place(vec2 p) {
  vec2 clip = (p - u_view.xy) / u_view.zw * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
}
`;
const RECT_VS = `${HEAD}${IN}
void main() {
  v_cell = a_cell; v_color = a_color; v_extra = a_extra; v_shape = a_shape;
  v_p = mix(a_cell.xy, a_cell.zw, vec2(gl_VertexID & 1, gl_VertexID >> 1));
  place(v_p);
}`;
const POLAR_VS = `${HEAD}${IN}
uniform vec3 u_center;                // of the picture, px, and the units of a turn
const float TURN = 6.28318530718;
void main() {
  v_cell = vec4(a_cell.x / u_center.z * TURN, a_cell.y, a_cell.z / u_center.z * TURN, a_cell.w);
  v_color = a_color; v_extra = a_extra; v_shape = a_shape;
  float grow = 1.5 + (a_shape.x == ${Shape.GLOW_RADIAL}.0 ? a_shape.y : 0.0);
  float inner = max(0.0, a_cell.y - grow);
  float a0 = v_cell.x;
  float a1 = v_cell.z;
  float spread = grow < inner ? asin(grow / inner) : TURN;
  if (a1 - a0 + 2.0 * spread >= TURN) { a0 = 0.0; a1 = TURN; } else { a0 -= spread; a1 += spread; }
  float th = mix(a0, a1, float(gl_VertexID >> 1) / ${STEPS}.0);
  // the outer edge pushed out, so that the chords cover the arc
  float r = (gl_VertexID & 1) == 1 ? (a_cell.w + grow) / cos((a1 - a0) / (2.0 * ${STEPS}.0)) : inner;
  v_p = r * vec2(sin(th), -cos(th));
  place(u_center.xy + v_p);
}`;
const FS_IN = `flat in vec4 v_cell;
flat in vec4 v_color;
flat in vec4 v_extra;
flat in vec4 v_shape;
in vec2 v_p;
uniform vec3 u_origin;                // what v_p counts from in the picture
uniform vec4 u_bands;                 // period, soft edge (px), cos, sin of the slope
out vec4 o;
float band(vec2 p) {
  float v = mod(u_bands.z * p.y - u_bands.w * p.x, u_bands.x);
  float d = u_bands.x / 4.0 - abs(v - u_bands.x / 2.0);
  return smoothstep(0.0, 1.0, d / u_bands.y + 0.5);
}
void paint(float cover, float along) {
  if (cover <= 0.0) discard;
  vec3 c = v_color.rgb;
  if (v_extra.w == 1.0) c = mix(c, v_extra.rgb, ${BAND} * band(v_p + u_origin.xy));
  if (v_extra.w == 2.0 && mod(along, v_extra.x) >= v_extra.y) discard;
  float a = v_color.a * cover;
  o = vec4(c * a, a);
}
// half a Gaussian's shadow of an edge at its line, nothing at t = 1
float fade(float t) { t = clamp(1.0 - t, 0.0, 1.0); return 0.5 * t * t; }
`;
const RECT_FS = `${HEAD}${FS_IN}
void main() {
  int shape = int(v_shape.x);
  vec4 c = v_cell;
  vec2 p = v_p;
  if (shape == ${Shape.GLOW}) {
    int side = int(v_shape.z);
    float d = side == 0 ? c.w - p.y : side == 1 ? p.x - c.x : side == 2 ? p.y - c.y : c.z - p.x;
    paint(fade(d / v_shape.y), 0.0);
    return;
  }
  if (shape == ${Shape.FILL}) {
    float cover = 1.0;
    float r = v_shape.y;
    if (r > 0.0) {
      vec2 q = p - (c.xy + c.zw) * 0.5;
      int corner = q.y < 0.0 ? (q.x < 0.0 ? 0 : 1) : (q.x < 0.0 ? 3 : 2);
      vec2 e = abs(q) - (c.zw - c.xy) * 0.5 + r;
      if ((int(v_shape.z) & (1 << corner)) != 0 && e.x > 0.0 && e.y > 0.0) cover = clamp(r - length(e) + 0.5, 0.0, 1.0);
    }
    paint(cover, v_extra.z == 0.0 ? p.x : p.y);
    return;
  }
  // around a corner: its middle is the inner corner of the cell
  int corner = int(v_shape.z);
  vec2 m = vec2(corner == 0 || corner == 3 ? c.z : c.x, corner < 2 ? c.w : c.y);
  float d = length(p - m);
  if (shape == ${Shape.RING}) paint(clamp(v_shape.y - d + 0.5, 0.0, 1.0) * clamp(d - (v_shape.y - v_shape.w) + 0.5, 0.0, 1.0), 0.0);
  else paint(d < v_shape.w ? 0.0 : fade((d - v_shape.w) / v_shape.y), 0.0);
}`;
const POLAR_FS = `${HEAD}${FS_IN}
const float PI = 3.14159265359;
void main() {
  int shape = int(v_shape.x);
  vec4 c = v_cell;
  vec2 p = v_p;
  float r = length(p);
  // how far inside the two radial sides
  float d0 = dot(p, vec2(cos(c.x), sin(c.x)));
  float d1 = -dot(p, vec2(cos(c.z), sin(c.z)));
  bool whole = c.z - c.x >= 2.0 * PI - 1e-4;
  bool narrow = c.z - c.x <= PI;
  float ring = c.y > 0.0 ? min(r - c.y, c.w - r) : c.w - r;
  if (shape == ${Shape.GLOW_RADIAL}) {
    // on the outer side of one of them, and round its ends
    float d = v_shape.z > 0.0 ? -d0 : -d1;
    vec2 along = v_shape.z > 0.0 ? vec2(sin(c.x), -cos(c.x)) : vec2(sin(c.z), -cos(c.z));
    if (d <= 0.0 || dot(p, along) <= 0.0) discard;
    paint(fade(length(vec2(d, max(-ring, 0.0))) / v_shape.y), 0.0);
    return;
  }
  float sides = whole ? 1e4 : narrow ? min(d0, d1) : max(d0, d1);
  if (shape == ${Shape.GLOW}) {
    paint(clamp(sides + 0.5, 0.0, 1.0) * fade((v_shape.z == 0.0 ? c.w - r : r - c.y) / v_shape.y), 0.0);
    return;
  }
  float cover = clamp(min(sides, ring) + 0.5, 0.0, 1.0);
  if (shape == ${Shape.RADIAL}) {
    float d = v_shape.z > 0.0 ? d0 : d1;
    vec2 along = v_shape.z > 0.0 ? vec2(sin(c.x), -cos(c.x)) : vec2(sin(c.z), -cos(c.z));
    if (dot(p, along) <= 0.0) discard;
    cover *= clamp(v_shape.y - d + 0.5, 0.0, 1.0);
  }
  float th = atan(p.x, -p.y);
  paint(cover, v_extra.z == 0.0 ? (th < 0.0 ? th + 2.0 * PI : th) * (c.y + c.w) * 0.5 : r);
}`;

interface Program {
  program: WebGLProgram;
  view: WebGLUniformLocation | null;
  bands: WebGLUniformLocation | null;
  origin: WebGLUniformLocation | null;
  center: WebGLUniformLocation | null;
}

/** All that is lit: its shapes, one lot over the other, and the part of the picture they are in. */
export interface Sheet {
  shapes: readonly Shapes[];
  box: Box;
  space: Space;
  dpr: number;
}

export class MarkLayer {
  private gl: WebGL2RenderingContext | null = null;
  private rect: Program | null = null;
  private polar: Program | null = null;
  private buffer: WebGLBuffer | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private room = 0;
  private fence: WebGLSync | null = null;
  private last: Sheet | null = null;

  private readonly watch: ContextWatch;

  /** `failed`: nothing can be lit, and why (once); null: it can again. */
  constructor(private readonly canvas: HTMLCanvasElement, private readonly failed: (why: GlError | null) => void) {
    this.watch = watchContext(canvas, {
      isLost: () => !!this.gl?.isContextLost(),
      lost: this.lost,
      back: this.restored,
      gone: () => this.fail(new GlError("lost", "the context was lost")),
    });
  }

  private fail(why: GlError): void {
    if (this.off) return;
    this.off = true;
    this.failed(why);
  }
  private off = false;

  /** The context and the program, before they are needed: compiling them takes a tenth of a second,
   *  and the driver only does it when something is drawn with them. */
  warm(polar: boolean): void {
    if (this.last || (polar ? this.polar : this.warmed) || !this.ready(polar)) return;
    const one = new Shapes();
    one.put([0, 0, 1, 1], [0, 0, 0, 0], 0);
    this.paint({ shapes: [one], box: { x: 0, y: 0, w: 1, h: 1 }, space: { w: 1, h: 1, gapX: 0, gapY: 0, polar: polar ? { cx: 0, cy: 0, unit: 1 } : null }, dpr: 1 }, 0, 0, 1, 1);
    this.gl!.flush();
    if (!this.warmed) {
      // and the compositor makes its own ready when it puts such a layer on the screen: for two
      // frames, a clear pixel
      Object.assign(this.canvas.style, { visibility: "visible", opacity: "0.01" });
      const off = () => !this.last && Object.assign(this.canvas.style, { visibility: "hidden", opacity: "0" });
      requestAnimationFrame(() => requestAnimationFrame(off));
    }
    this.warmed = true;
  }
  private warmed = false;

  private ready(polar: boolean): boolean {
    if (this.off) return false;
    try {
      if (!this.gl) {
        if (this.canvas.width !== 1) this.canvas.width = this.canvas.height = 1;
        this.gl = webgl2(this.canvas, { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false });
      }
      if (!this.gl.isContextLost()) {
        this.rect ??= this.make(RECT_VS, RECT_FS);
        if (polar) this.polar ??= this.make(POLAR_VS, POLAR_FS);
      }
    } catch (err) {
      if (!(err instanceof GlError)) throw err;
      this.fail(err);
      return false;
    }
    this.watch.look(); // (it is drawn when it is back)
    return !this.gl.isContextLost();
  }

  /** The GPU is still at the last one. */
  busy(): boolean {
    const { gl, fence } = this;
    if (!gl || !fence || gl.isContextLost()) return false;
    if (gl.getSyncParameter(fence, gl.SYNC_STATUS) !== gl.SIGNALED) return true;
    gl.deleteSync(fence);
    this.fence = null;
    return false;
  }

  draw(s: Sheet): void {
    this.last = s;
    if (!this.ready(!!s.space.polar)) return;
    const gl = this.gl!;
    const { canvas } = this;
    const up = (n: number, have: number, most: number) => Math.max(have > 1 ? Math.min(have, most) : 0, Math.min(most, Math.ceil(n / STEP) * STEP));
    const [w, h] = [up(s.box.w, canvas.width, s.space.w), up(s.box.h, canvas.height, s.space.h)];
    canvas.style.display = "";
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    // all of it inside the picture
    const [x, y] = [Math.max(0, Math.min(s.box.x, s.space.w - w)), Math.max(0, Math.min(s.box.y, s.space.h - h))];
    Object.assign(canvas.style, { left: `${x / s.dpr}px`, top: `${y / s.dpr}px`, width: `${w / s.dpr}px`, height: `${h / s.dpr}px` });
    this.paint(s, x, y, w, h);
    if (this.fence) gl.deleteSync(this.fence);
    this.fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
  }

  private paint(s: Sheet, x: number, y: number, w: number, h: number): void {
    const gl = this.gl!;
    const { polar } = s.space;
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const p = polar ? this.polar : this.rect;
    if (p) {
      gl.useProgram(p.program);
      gl.uniform4f(p.view, x, y, w, h);
      gl.uniform4f(p.bands, BANDS.period * s.dpr, BANDS.soft * s.dpr, Math.cos(BANDS.angle), Math.sin(BANDS.angle));
      gl.uniform3f(p.origin, polar?.cx ?? 0, polar?.cy ?? 0, 0);
      if (polar) gl.uniform3f(p.center, polar.cx, polar.cy, polar.unit);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      for (const shapes of s.shapes) {
        if (!shapes.count) continue;
        this.upload(gl, shapes);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, polar ? 2 * (STEPS + 1) : 4, shapes.count);
      }
      gl.bindVertexArray(null);
    }
  }

  private upload(gl: WebGL2RenderingContext, shapes: Shapes): void {
    if (!this.vao) {
      this.vao = gl.createVertexArray();
      this.buffer = gl.createBuffer();
      gl.bindVertexArray(this.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
      for (let i = 0; i < 4; i++) {
        gl.enableVertexAttribArray(i + 1);
        gl.vertexAttribPointer(i + 1, 4, gl.FLOAT, false, STRIDE * 4, i * 16);
        gl.vertexAttribDivisor(i + 1, 1);
      }
    } else {
      gl.bindVertexArray(this.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    }
    const n = shapes.count * STRIDE;
    if (n > this.room) gl.bufferData(gl.ARRAY_BUFFER, (this.room = shapes.data.length) * 4, gl.DYNAMIC_DRAW);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, shapes.data, 0, n);
  }

  private make(vs: string, fs: string): Program | null {
    const gl = this.gl!;
    const program = link(gl, vs, fs);
    const at = (name: string) => uniform(gl, program, name);
    return program && { program, view:at("u_view"), bands: at("u_bands"), origin: at("u_origin"), center: at("u_center") };
  }

  private readonly lost = (): void => {
    this.rect = this.polar = this.vao = this.buffer = this.fence = null;
    this.room = 0;
    this.warmed = false;
  };
  private readonly restored = (): void => {
    if (this.off) this.failed(null);
    this.off = false;
    if (this.last) this.draw(this.last);
  };

  /** Nothing has been lit for a while: no memory is kept but the program's. */
  rest(): void {
    this.last = null;
    if (this.canvas.width > 1) this.canvas.width = this.canvas.height = 1;
    this.canvas.style.display = "none"; // (hidden only, the compositor would hold on to its last picture)
    if (this.gl && this.buffer) {
      this.gl.deleteBuffer(this.buffer);
      this.gl.deleteVertexArray(this.vao);
    }
    this.buffer = this.vao = null;
    this.room = 0;
    this.gl?.flush(); // or it would wait for the next one to be drawn
  }

  drop(): void {
    this.watch.stop();
    this.rest();
    this.gl?.getExtension("WEBGL_lose_context")?.loseContext();
    this.gl = this.rect = this.polar = this.fence = null;
  }
}

/** The veils' colours, over what isn't lit. */
export const veils = () => {
  const T = palette().treemap.pointed;
  return { full: T.veil, light: T.veilLight };
};
/** How much of a label is left under a veil. */
export const seenThrough = (veil: string): number => 1 - rgba(veil)[3];
