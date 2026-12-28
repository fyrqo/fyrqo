/** What a CI job shows of a log that is gone with its runner. */

const END = 200
/** Lines of one failed test at the most: a compared page can be very long. */
const OF_ONE = 80
/** The line that ends a test's own output. */
const RESULT = /^\((pass|skip|todo|fail)\)/

/** The line that begins what one failed Rust test printed, and the one after the last of them. */
const RUST_TEST = /^---- .+ stdout ----$/
const RUST_NAMES = 'failures:'
const RUST_RESULT = /^test result: /

/** The end of what each failed test of `cargo test` printed: the panic that failed it is the last one there. */
function failedRust(lines: readonly string[]): string[] {
  const failed: string[] = []
  let start = -1
  for (const [i, line] of lines.entries()) {
    const next = RUST_TEST.test(line)
    if (start >= 0 && (next || line === RUST_NAMES || RUST_RESULT.test(line))) {
      const from = Math.max(start + 1, i - OF_ONE)
      failed.push(lines[start] ?? '', ...lines.slice(from, i))
      start = -1
    }
    if (next) start = i
  }
  return failed
}

/**
 * The last lines of a log, after the output of each test that failed: `bun test` writes the error above its `(fail)`
 * line, and names the test alone at the end. `cargo test` writes it before what the tests' servers logged.
 */
export function endOfLog(log: string): string {
  const lines = log.trimEnd().split('\n')
  const cut = Math.max(0, lines.length - END)
  const failed = failedRust(lines.slice(0, cut))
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
