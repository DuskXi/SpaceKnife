// Ports that the system picks, but for those that browsers refuse to connect to (crates/sk-server/src/
// ports.rs says why and where the list is from; tools/tests/ports.test.mjs holds the two together).

export const REFUSED = [1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080];

/** How many ports are asked for at most. */
const TRIES = 32;

/** The ports that come first, as if the system had picked them: for the tests, never in a package. */
export const firstPorts = (packaged: boolean): number[] => (packaged ? [] : (process.env.SPACEKNIFE_PROBE_PORTS ?? "").split(",").map(Number).filter(Boolean));

/** What `open` opens at a port that the system picks (0): the first that browsers connect to. The others
 *  are kept until then, or the same could come again. */
export async function picked<T>(first: number[], open: (port: number) => Promise<T>, port: (it: T) => number, close: (it: T) => void): Promise<T> {
  const held: T[] = [];
  try {
    for (let n = 0; n < TRIES; n++) {
      const it = await open(first[n] ?? 0);
      if (!REFUSED.includes(port(it))) return it;
      held.push(it);
    }
    throw new Error("the system picks only ports that browsers refuse to connect to");
  } finally {
    held.forEach(close);
  }
}
