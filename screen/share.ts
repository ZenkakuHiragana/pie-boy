/**
 * The size of a part of a layout (screen/layout.ts): a share of the terminal's width
 * or height. Apart from the layout, so that config.ts checks sizes without loading it.
 */

/** A share of the terminal's width (for a node in a row) or height (in a column), such as "30%". */
export type Share = `${number}%`;

/** A `size` as a fraction. Throws when it is not a share between 0% and 100%. */
export function shareFraction(size: string): number {
  const match = /^(\d+(?:\.\d+)?)%$/.exec(size);
  const percent = match ? Number(match[1]) : Number.NaN;
  if (!(percent > 0 && percent < 100)) throw new Error(`size "${size}" is not a share between 0% and 100%`);
  return percent / 100;
}
