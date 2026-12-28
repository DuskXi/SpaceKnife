// Markdown as models write it, as a tree; ui/markdown.js makes elements of it. Text only ever
// becomes text: HTML in it stays visible as it is written, links and pictures name their address
// and load nothing.
//
// Blocks: { type: "p" | "h" (level) | "code" (lang, text) | "quote" (blocks) | "hr" | "table" (head,
//   rows, align) | "list" (ordered, start, items: { blocks, done? }) , source }
// Inlines: { type: "text" (text) | "code" | "strong" | "em" | "del" (kids) | "link" (kids, url) |
//   "br" | "path" (text) }

const FENCE = /^( {0,3})(`{3,}|~{3,})\s*([^`]*)$/;
const HEADING = /^ {0,3}(#{1,6})\s+(\S.*)$/;
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const ITEM = /^( *)([-*+]|\d{1,9}[.)])(?:\s+(.*)|)$/;
const QUOTE = /^ {0,3}> ?(.*)$/;
const DIVIDER = /^ {0,3}\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

/** How far an inline mark looks for its other half, and how many it tries. Texts come from a model or a
 *  file name: one full of marks must not take longer for every letter it has. */
const FAR = 1000;
const TRIES = 20;

/** A heading's text without the `#`s that may close it. */
function heading(text) {
  let end = text.trimEnd().length;
  let marks = end;
  while (text[marks - 1] === "#") marks--;
  if (marks === 0 || /\s/.test(text[marks - 1])) end = marks;
  return text.slice(0, end).trimEnd();
}

/** Blocks of a text; each has its `source`, so that what hasn't changed needs no new elements. */
export function blocks(text, depth = 0) {
  return group(text.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n"), depth);
}

function group(lines, depth) {
  const out = [];
  let i = 0;
  const add = (from, block) => out.push({ ...block, source: lines.slice(from, i).join("\n") });
  while (i < lines.length) {
    const from = i;
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const [, indent, mark, lang] = fence;
      const body = [];
      const end = new RegExp(`^ {0,3}${mark[0] === "~" ? "~" : "`"}{${mark.length},}\\s*$`);
      for (i++; i < lines.length && !end.test(lines[i]); i++) body.push(lines[i].startsWith(indent) ? lines[i].slice(indent.length) : lines[i]);
      i++; // the closing fence, if it has come
      add(from, { type: "code", lang: lang.trim().split(/\s/)[0], text: body.join("\n") });
      continue;
    }
    const h = HEADING.exec(line);
    if (h) {
      i++;
      add(from, { type: "h", level: h[1].length, text: heading(h[2]) });
      continue;
    }
    if (RULE.test(line)) {
      i++;
      add(from, { type: "hr" });
      continue;
    }
    if (QUOTE.test(line) && depth < 6) {
      const body = [];
      for (; i < lines.length && lines[i].trim(); i++) body.push(QUOTE.exec(lines[i])?.[1] ?? lines[i]);
      add(from, { type: "quote", blocks: group(body, depth + 1) });
      continue;
    }
    if (ITEM.test(line) && depth < 8) {
      const list = items(lines, i, depth);
      i = list.next;
      add(from, list.block);
      continue;
    }
    if (line.includes("|") && i + 1 < lines.length && DIVIDER.test(lines[i + 1]) && lines[i + 1].includes("-")) {
      const head = cells(line);
      const marks = cells(lines[i + 1]);
      if (marks.length === head.length) {
        const align = marks.map((m) => (/^:-+:$/.test(m) ? "center" : /^-+:$/.test(m) ? "right" : ""));
        const rows = [];
        for (i += 2; i < lines.length && lines[i].trim() && lines[i].includes("|"); i++) {
          const row = cells(lines[i]);
          rows.push(head.map((_, n) => row[n] ?? ""));
        }
        add(from, { type: "table", head, align, rows });
        continue;
      }
    }
    const body = [line.trim()];
    for (i++; i < lines.length && lines[i].trim() && !starts(lines, i); i++) body.push(lines[i].trim());
    add(from, { type: "p", text: body.join("\n") });
  }
  return out;
}

/** Whether a line starts another block in the middle of a paragraph. */
function starts(lines, i) {
  const l = lines[i];
  if (FENCE.test(l) || HEADING.test(l) || RULE.test(l) || QUOTE.test(l)) return true;
  const item = ITEM.exec(l);
  // (a line that begins with a year is no list)
  if (item && item[3] && (!/^\d/.test(item[2]) || /^1[.)]$/.test(item[2]))) return true;
  return l.includes("|") && i + 1 < lines.length && lines[i + 1].includes("|") && DIVIDER.test(lines[i + 1]);
}

function items(lines, from, depth) {
  const first = ITEM.exec(lines[from]);
  const base = first[1].length;
  const ordered = /\d/.test(first[2]);
  const block = { type: "list", ordered, start: ordered ? parseInt(first[2], 10) : 1, items: [] };
  let i = from;
  while (i < lines.length) {
    const m = ITEM.exec(lines[i]);
    if (!m || m[1].length < base || m[1].length > base + 1 || /\d/.test(m[2]) !== ordered || RULE.test(lines[i])) break;
    const inner = m[1].length + m[2].length + 1;
    const body = [m[3] ?? ""];
    for (i++; i < lines.length; i++) {
      const l = lines[i];
      if (!l.trim()) {
        // an empty line: the item goes on if what follows is set in
        let k = i + 1;
        while (k < lines.length && !lines[k].trim()) k++;
        const next = lines[k];
        if (next === undefined || next.search(/\S/) < Math.min(inner, base + 2)) break;
        body.push("");
        continue;
      }
      const indent = l.search(/\S/);
      if (indent > base + 1) body.push(l.slice(Math.min(indent, inner)));
      else if (ITEM.test(l) || HEADING.test(l) || FENCE.test(l) || RULE.test(l) || QUOTE.test(l)) break;
      else if (!lines[i - 1].trim()) break;
      else body.push(l.trim()); // a long line that was wrapped
    }
    const task = /^\[([ xX])\]\s+/.exec(body[0]);
    if (task) body[0] = body[0].slice(task[0].length);
    block.items.push({ blocks: group(body, depth + 1), ...(task && { done: task[1] !== " " }) });
    // empty lines between two items of one list
    let k = i;
    while (k < lines.length && !lines[k].trim()) k++;
    const more = k < lines.length && ITEM.exec(lines[k]);
    if (more && more[1].length >= base && more[1].length <= base + 1 && /\d/.test(more[2]) === ordered) i = k;
    else break;
  }
  return { block, next: i };
}

/** A table row's cells; `\|` and a bar in code belong to the cell. */
function cells(line) {
  const out = [""];
  let code = false;
  const s = line.trim().replace(/^\|/, "").replace(/([^\\]|^)\|$/, "$1");
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "\\" && s[i + 1] === "|") {
      out[out.length - 1] += "|";
      i++;
    } else if (s[i] === "|" && !code) out.push("");
    else {
      if (s[i] === "`") code = !code;
      out[out.length - 1] += s[i];
    }
  }
  return out.map((c) => c.trim());
}

const WORD = /[\p{L}\p{N}]/u;
const PUNCTUATION = /[!-/:-@[-`{-~]/;

/** The inlines of a text. `pathAt(text, i)`: the length of a known path that starts there, or 0. */
export function inlines(text, pathAt = () => 0, depth = 0) {
  const out = [];
  let plain = "";
  const flush = () => {
    if (plain) out.push({ type: "text", text: plain });
    plain = "";
  };
  const put = (x) => (flush(), out.push(x));
  let i = 0;
  const open = new Set(); // runs of ` that nothing closes any more
  while (i < text.length) {
    const c = text[i];
    if (c === "\n") {
      plain = plain.replace(/ +$/, "");
      put({ type: "br" });
      i++;
      continue;
    }
    const path = pathAt(text, i);
    if (path) {
      put({ type: "path", text: text.slice(i, i + path) });
      i += path;
      continue;
    }
    if (c === "`") {
      const run = /^`+/.exec(text.slice(i))[0];
      let end = open.has(run) ? -1 : i + run.length;
      while (end >= 0) {
        end = text.indexOf(run, end);
        if (end < 0 || text[end + run.length] !== "`") break;
        while (text[end] === "`") end++;
      }
      if (end > 0) {
        let code = text.slice(i + run.length, end).replace(/\n/g, " ");
        if (/^ .* $/.test(code) && code.trim()) code = code.slice(1, -1);
        put({ type: "code", text: code });
        i = end + run.length;
      } else {
        open.add(run);
        plain += run;
        i += run.length;
      }
      continue;
    }
    if (c === "\\" && PUNCTUATION.test(text[i + 1] ?? "") && !/[\\/:\w]/.test(text[i - 1] ?? " ")) {
      plain += text[i + 1];
      i += 2;
      continue;
    }
    if (depth < 8 && (c === "*" || c === "_" || c === "~")) {
      const found = emphasis(text, i);
      if (found) {
        put({ type: found.type, kids: inlines(found.inner, pathAt, depth + 1) });
        i = found.end;
        continue;
      }
    }
    if (depth < 8 && (c === "[" || (c === "!" && text[i + 1] === "["))) {
      const m = /^!?\[((?:[^[\]]|\[[^[\]]*\])*)\]\(\s*<?([^\s)>]*)>?(?:\s+["'][^"']*["'])?\s*\)/.exec(text.slice(i, i + 2 * FAR));
      if (m) {
        put({ type: "link", url: m[2], ...(c === "!" && { image: m[1] }), kids: inlines(m[1] || m[2], pathAt, depth + 1) });
        i += m[0].length;
        continue;
      }
    }
    plain += c;
    i++;
  }
  flush();
  return out;
}

/** `**strong**`, `*em*`, `_em_`, `~~del~~` that starts at `i`; looked for only as far as [FAR]. */
function emphasis(text, i) {
  const c = text[i];
  let run = 1;
  while (text[i + run] === c && run < 4) run++;
  if (c === "_" && WORD.test(text[i - 1] ?? " ")) return null;
  const near = text.slice(i, i + FAR);
  for (const n of c === "~" ? [2] : run >= 2 ? [2, 1] : [1]) {
    if (run < n || /\s/.test(near[n] ?? " ")) continue;
    const mark = c.repeat(n);
    let ticks = 0; // up to `seen`
    let seen = 0;
    let end = near.indexOf(mark, n);
    for (let tries = 0; end >= 0 && tries < TRIES; tries++, end = near.indexOf(mark, end + 1)) {
      if (end === n || /\s/.test(near[end - 1])) continue;
      // `**a *b***`: the longer run closes at its end
      if (n === 1 && (near[end + 1] === c || near[end - 1] === c)) {
        while (near[end + 1] === c) end++;
        continue;
      }
      while (n === 2 && near[end + 2] === c) end++;
      if (c === "_" && WORD.test(near[end + n] ?? " ")) continue;
      // a mark in code closes nothing
      for (; seen < end; seen++) if (near[seen] === "`") ticks++;
      if (ticks % 2) continue;
      return { type: c === "~" ? "del" : n === 2 ? "strong" : "em", inner: near.slice(n, end), end: i + end + n };
    }
  }
  return null;
}
