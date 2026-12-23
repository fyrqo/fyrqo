/** The lowest Bun the package runs on (`engines.bun`), which CI runs the tests on, too. */
const MIN_BUN = [1, 4, 5]

/** Whether a version comes before another one, given by its numbers. */
function older(version: string, min: readonly number[]): boolean {
  const parts = version.split(/[.-]/).map(Number)
  for (let i = 0; i < min.length; i++) {
    const a = parts[i] ?? 0
    const b = min[i] ?? 0
    if (a !== b) return a < b
  }
  return false
}

/**
 * What a project is told that runs on an older Bun than Fyrqo needs. This module imports nothing: such a Bun may be
 * unable to read the others.
 */
export const oldBun = (version: string): { message: string; fix: string } | undefined =>
  older(version, MIN_BUN)
    ? {
        message: `Fyrqo needs Bun ${MIN_BUN.join('.')} or newer, this is ${version}`,
        fix: 'bun upgrade',
      }
    : undefined
