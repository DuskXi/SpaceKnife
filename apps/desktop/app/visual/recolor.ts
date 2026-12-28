// The same picture in other colours (another class level): the fills go from the old ones to the new
// ones in the shader (treemap/gl.ts recolor), blocks stay where they are. For as long as that takes
// a component keeps the fills and the labels it had; the labels' ink changes half way.

import { fillsOf } from "@/treemap/gl";

export const RECOLOR_MS = 180;

export class Fade<Text> {
  private before: Float32Array | null = null;
  private old: readonly Text[] | null = null;

  constructor(private readonly stride: number) {}

  /** Before the new colours are painted: `data` the instances on the screen (none: no fade), of the
   * main picture only. A fade that is on its way goes on from where the last one was going to. */
  start(data: Float32Array | undefined, count: number, texts: readonly Text[]): void {
    this.before = data && count ? fillsOf(data, count, this.stride) : null;
    this.old = this.before ? texts : null;
  }

  /** What the buffer beside the new instances has to hold; null: nothing is fading. An instance the
   * old picture did not have (the hovered block's edge) is as it is. */
  fills(data: Float32Array, count: number): Float32Array | null {
    if (!this.before) return null;
    const out = fillsOf(data, count, this.stride);
    out.set(this.before.subarray(0, Math.min(this.before.length, out.length)));
    return out;
  }

  /** Once: it has arrived. */
  over(mix = 1): boolean {
    if (!this.before || mix < 1) return false;
    this.before = this.old = null;
    return true;
  }

  /** The labels in their old ink, for the first half; null: the new ones. */
  texts(mix = 1): Text[] | null {
    return this.old && mix < 0.5 ? (this.old as Text[]) : null;
  }
}
