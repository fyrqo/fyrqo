// What the parity check compares of two runtimes' Set-Cookie lines.

/** A cookie line without its value, for messages: values are random, and may be a session. */
export const masked = (line: string): string => line.replace(/=[^;]*/, '=…')
const valueless = (line: string): string => masked(line).replace(/Max-Age=\d+/, 'Max-Age=…')
const ageOf = (line: string): number | undefined => {
  const m = /Max-Age=(\d+)/.exec(line)
  return m ? Number(m[1]) : undefined
}

/**
 * Whether two answers set the same cookies: names and attributes must match; values are random. A session's Max-Age is
 * what is left of its life in whole seconds from when the request made it, and two requests a moment apart can
 * straddle a second (86400 and 86399), so the two may differ by one.
 */
export function sameCookieShapes(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false
  return a.every((line, i) => {
    const other = b[i] ?? ''
    if (valueless(line) !== valueless(other)) return false
    const [x, y] = [ageOf(line), ageOf(other)]
    return x === y || (x !== undefined && y !== undefined && Math.abs(x - y) <= 1)
  })
}
