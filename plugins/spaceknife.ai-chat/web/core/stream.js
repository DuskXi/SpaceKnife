// The two ways model services stream: server-sent events (OpenAI and those that follow it, Claude,
// Gemini) and one JSON value a line (Ollama). `body` gives texts, cut anywhere.

/** The lines of a stream, without their ends; the last one also when nothing ends it. */
export async function* lines(body) {
  let rest = "";
  for await (const text of body) {
    rest += text;
    let from = 0;
    for (let end; (end = rest.indexOf("\n", from)) >= 0; from = end + 1) {
      yield rest.slice(from, rest[end - 1] === "\r" && end > from ? end - 1 : end);
    }
    rest = rest.slice(from);
  }
  if (rest) yield rest;
}

/** Server-sent events as `{ event, data }`; comments (`: keep-alive`) are left out. */
export async function* events(body) {
  let event = "";
  let data = [];
  for await (const line of lines(body)) {
    if (line === "") {
      if (data.length) yield { event, data: data.join("\n") };
      event = "";
      data = [];
      continue;
    }
    const colon = line.indexOf(":");
    if (colon === 0) continue;
    const name = colon < 0 ? line : line.slice(0, colon);
    const value = colon < 0 ? "" : line.slice(line[colon + 1] === " " ? colon + 2 : colon + 1);
    if (name === "data") data.push(value);
    else if (name === "event") event = value;
  }
  // some servers close without the empty line at the end
  if (data.length) yield { event, data: data.join("\n") };
}

/** One JSON value a line. */
export async function* jsonLines(body) {
  for await (const line of lines(body)) if (line.trim()) yield JSON.parse(line);
}
