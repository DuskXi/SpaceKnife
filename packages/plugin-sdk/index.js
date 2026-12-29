// The few lines that every plugin would write again otherwise. Everything else of the package is types,
// and what is needed while developing.

export function teller(sk) {
  const drawn = sk.has("busy.set");
  const jobs = []; // what goes on now; the one begun last is the one that is shown
  const tell = () => {
    if (!drawn) return;
    if (jobs.length) sk.busy.set(jobs.at(-1).words);
    else sk.busy.done();
  };
  if (drawn) sk.on("stop", () => jobs.at(-1)?.controller.abort());

  async function during(first, work) {
    const controller = new AbortController();
    const job = { controller, words: first };
    const say = (now) => {
      job.words = { ...first, ...now };
      if (job === jobs.at(-1)) tell();
    };
    jobs.push(job);
    tell();
    try {
      return await work({ signal: controller.signal, stop: () => controller.abort(), say });
    } finally {
      // done, failed or stopped: whatever became of it, it is over
      jobs.splice(jobs.indexOf(job), 1);
      tell();
    }
  }

  return { drawn, during };
}

export async function survey(sk, question, how) {
  const all = await sk.tools.call("survey", question, how);
  for (let next = all.next; next; ) {
    const page = await sk.tools.call("survey", { scan_id: question.scan_id, next }, how);
    for (const [name, table] of Object.entries(page.tables)) all.tables[name].rows.push(...table.rows);
    next = page.next;
  }
  for (const table of Object.values(all.tables)) table.more = false;
  all.next = null;
  return all;
}

// Names of files come from anywhere: what a spreadsheet would take for a formula gets a `'` in front. So
// does what would begin a cell of its own where rows are split at `;` (Excel goes by the country):
// quotes don't keep it together there.
const cell = (value) => {
  if (typeof value === "number") return String(value);
  let text = String(value ?? "").replace(/([;\t\r\n])(?=[\s"]*[=+\-@＝＋－＠])/g, "$1'");
  if (/^(\s*[=+\-@＝＋－＠]|[\t\r\n])/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

// (the mark at the start tells Excel that it is UTF-8)
export const csv = (rows) => `\ufeff${rows.map((row) => row.map(cell).join(",")).join("\r\n")}\r\n`;

const UNITS = ["B", "KB", "MB", "GB", "TB", "PB"];

// (an object, so that `list.map(size)` is right)
export function size(bytes, { base = /Mac/.test(globalThis.navigator?.userAgent) ? 1000 : 1024 } = {}) {
  let value = Math.abs(bytes);
  let unit = 0;
  for (; value >= base && unit < UNITS.length - 1; unit++) value /= base;
  const sign = bytes < 0 ? "-" : "";
  if (!unit) return `${sign}${Math.trunc(value)} B`;
  // what lies exactly in the middle goes to the even one, as SpaceKnife rounds it
  const digits = value >= 100 ? 0 : 1;
  const tenths = value * 10 ** digits;
  const n = tenths % 1 === 0.5 && Math.floor(tenths) % 2 === 0 ? Math.floor(tenths) : Math.round(tenths);
  return `${sign}${(n / 10 ** digits).toFixed(digits)} ${UNITS[unit]}`;
}
