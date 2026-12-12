/**
 * Work that could hold Pi up for long, such as the diff of a file of a million lines or
 * the measure of a long branch, is written as a generator that yields every few hundred
 * steps, and run in turns: after about TURN_MS of it, Pi gets the event loop to draw and
 * take keys before the work goes on.
 */

/** Work done before Pi gets a turn. */
const TURN_MS = 8;

/** Work running in turns: dropped by cancel, and whether it was done within its first turn. */
export interface Running {
  /** It was done in the turn startTurns ran it in, `done` called already. */
  readonly finished: boolean;
  /** Drop the rest: `done` is not called. */
  cancel(): void;
}

/**
 * Run a generator's steps, a turn now and the rest in later turns of the event loop, and
 * give `done` its value. Work short enough is done before startTurns returns.
 */
export function startTurns<T>(steps: Generator<unknown, T>, done: (value: T) => void): Running {
  let timer: ReturnType<typeof setImmediate> | undefined;
  let cancelled = false;
  /** A turn's steps; true when the work is done. */
  const turn = (): boolean => {
    const until = performance.now() + TURN_MS;
    for (;;) {
      const next = steps.next();
      if (next.done) {
        done(next.value);
        return true;
      }
      if (performance.now() >= until) return false;
    }
  };
  const later = () => {
    timer = setImmediate(() => {
      timer = undefined;
      if (!cancelled && !turn()) later();
    });
    // Work left undone does not keep Pi from exiting.
    timer.unref?.();
  };
  const finished = turn();
  if (!finished) later();
  return {
    finished,
    cancel: () => {
      cancelled = true;
      if (timer) clearImmediate(timer);
    },
  };
}

/** Run a generator's steps in turns (startTurns), for when it is done. */
export function inTurns<T>(steps: Generator<unknown, T>): Promise<T> {
  return new Promise((resolve) => startTurns(steps, resolve));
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
