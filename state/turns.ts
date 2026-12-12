/**
 * Work that could hold Pi up for long, such as the diff of a file of a million lines,
 * is written as a generator that yields every few hundred steps, and run in turns:
 * after about TURN_MS of it, Pi gets the event loop to draw and take keys before the
 * work goes on.
 */

/** Work done before Pi gets a turn. */
const TURN_MS = 8;

/** Run a generator's steps, giving Pi a turn every TURN_MS. */
export async function inTurns<T>(steps: Generator<unknown, T>): Promise<T> {
  let since = performance.now();
  for (;;) {
    const next = steps.next();
    if (next.done) return next.value;
    if (performance.now() - since < TURN_MS) continue;
    await new Promise((resolve) => setImmediate(resolve));
    since = performance.now();
  }
}

/** Run a generator's steps without a pause, for work known to be short. */
export function atOnce<T>(steps: Generator<unknown, T>): T {
  for (;;) {
    const next = steps.next();
    if (next.done) return next.value;
  }
}

/** Steps between yields: a few hundred lines of a diff take well under TURN_MS. */
export const STEP = 512;
