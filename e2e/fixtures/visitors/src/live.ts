let open = 0

/** The live streams that are open in this process. */
export function live(change: number) {
  open += change
  return open
}
