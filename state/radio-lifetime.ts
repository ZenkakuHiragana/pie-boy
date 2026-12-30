/** Process-shared RADIO lifetime; no audio, network or feature implementation is loaded here. */
import type { RadioControl } from "../features/radio.ts";
import type { PieBoyState } from "./core.ts";

/** The radio by the PieBoyState of the pie-boy instance that shows it (see FeatureEnv). */
export const radios = new WeakMap<PieBoyState, RadioControl>();

export const RADIO = Symbol.for("pie-boy.radio");

export function stopRadio(): void {
  const shared = globalThis as { [RADIO]?: { dispose(): void } };
  shared[RADIO]?.dispose();
  delete shared[RADIO];
}
