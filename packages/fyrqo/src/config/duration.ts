/** Milliseconds per unit of a written duration (`'90s'`, `'15m'`). */
const UNITS: Record<string, number> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }

/**
 * Milliseconds in `'90s'`, `'15m'`, `'1h'`, `'2d'`, `'250ms'`, or a number of milliseconds. Throws, naming `what`, on
 * anything else (a negative or non-finite number too).
 */
export function duration(value: number | string, what = 'duration'): number {
  if (typeof value === 'number') {
    if (Number.isFinite(value) && value >= 0) return value
    throw new Error(`${what}: not a duration: ${value}`)
  }
  const m = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/.exec(value.trim())
  const unit = m?.[2] ? UNITS[m[2]] : undefined
  if (!m || unit === undefined) throw new Error(`${what}: not a duration: ${value}`)
  return Number(m[1]) * unit
}
