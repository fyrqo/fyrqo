/** What a CI job shows of a log that is gone with its runner. */

const END = 200
/** Lines of one failed test at the most: a compared page can be very long. */
const OF_ONE = 80
/** The line that ends a test's own output. */
const RESULT = /^\((pass|skip|todo|fail)\)/

/**
 * The last lines of a log, after the output of each test that failed: `bun test` writes the error above its `(fail)`
 * line, and names the test alone at the end.
 */
export function endOfLog(log: string): string {
  const lines = log.trimEnd().split('\n')
  const cut = Math.max(0, lines.length - END)
  const failed: string[] = []
  let start = 0
  for (const [i, line] of lines.entries()) {
    // From here on the last lines have all of it.
    if (start >= cut) break
    const result = RESULT.exec(line)?.[1]
    if (!result) continue
    if (result === 'fail') {
      failed.push(...lines.slice(Math.max(start, i + 1 - OF_ONE), Math.min(i + 1, cut)))
      if (i < cut) failed.push('')
    }
    start = i + 1
  }
  return [...failed, ...lines.slice(cut)].join('\n')
}
