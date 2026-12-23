let taken = 0

/** The next number. */
export function ticket(): number {
  taken++
  return taken
}
