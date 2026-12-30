/**
 * Gives the milliseconds until each next look, about `every`. Not in an even beat: calculations have one too, and each
 * look could come at the same moment of one.
 */
export function unevenBeat(): (every: number) => number {
  /** Between 0 and 1, spread evenly (by the golden ratio). */
  let beat = 0
  return (every) => {
    beat = (beat + 0.618) % 1
    return every * (0.75 + beat / 2)
  }
}
