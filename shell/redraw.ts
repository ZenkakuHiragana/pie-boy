/**
 * When the screen is drawn again. Each redraw of the screen also redraws the panels
 * shown, so what moves on screen (an animation, the clock) asks for the redraw it
 * needs, and the screen is not drawn on a fixed timer.
 */

export interface Redraw {
  /** The time the frame is drawn at: one Date.now() per turn of the event loop, so that the parts of a frame agree. */
  now(): number;
  /** Draw the screen again at `at` (ms since the epoch), at most 60 times a second; the earliest time asked for wins. */
  redrawAt(at: number): void;
  /** now() / ms, rounded down; the screen is drawn again when that changes. */
  every(ms: number): number;
  /** Forget the redraw asked for. */
  stop(): void;
}

export function createRedraw(requestRender: () => void): Redraw {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let wakeAt: number | undefined;
  let lastWake = -Infinity;
  let renderTime: number | undefined;
  const now = () => {
    if (renderTime === undefined) {
      renderTime = Date.now();
      setImmediate(() => { renderTime = undefined; });
    }
    return renderTime;
  };
  const redrawAt = (at: number) => {
    if (wakeAt !== undefined && wakeAt <= at) return;
    if (timer) clearTimeout(timer);
    wakeAt = at;
    timer = setTimeout(() => {
      timer = undefined;
      wakeAt = undefined;
      lastWake = Date.now();
      requestRender();
    }, Math.max(0, Math.ceil(Math.max(at, lastWake + 1000 / 60) - Date.now())));
    timer.unref?.();
  };
  const every = (ms: number) => {
    const value = Math.floor(now() / ms);
    redrawAt((value + 1) * ms);
    return value;
  };
  const stop = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    wakeAt = undefined;
  };
  return { now, redrawAt, every, stop };
}
