/** The warnings printed in this process. */
const printed = new Set<string>()

/** Prints a warning about the project at `root` once per start, not once per rebuild (again when its text changes). */
export function warnOnce(root: string, message: string): void {
  const id = `${root}\n${message}`
  if (printed.has(id)) return
  printed.add(id)
  console.warn(`[fyrqo] ${message}`)
}
