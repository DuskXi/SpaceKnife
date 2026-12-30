// What a plugin's page may post in a second before its process is ended (the Tauri shell's limits):
// counted in its preload, and again in the main process. Short messages cost the window's time and
// not their length, so they are counted too; the backend takes 50 a second.

const BYTES_PER_SECOND = 16 << 20;
const MESSAGES_PER_SECOND = 500;

/** The bytes and messages of the current second; `over` once they are too many. */
export class Rate {
  private second = 0;
  private bytes = 0;
  private messages = 0;
  over(length: number, now = Date.now()): boolean {
    const second = Math.floor(now / 1000);
    if (second !== this.second) [this.second, this.bytes, this.messages] = [second, 0, 0];
    this.bytes += length;
    this.messages++;
    return this.bytes > BYTES_PER_SECOND || this.messages > MESSAGES_PER_SECOND;
  }
}
