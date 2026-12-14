import { LOG_REDACT, LOG_REDACTED } from '#config/defaults'

/** The names `logs.redact` adds to the defaults, lowercased for matching in any case. */
export function redactNames(extra: readonly string[] = []): Set<string> {
  return new Set([...LOG_REDACT, ...extra].map((n) => n.toLowerCase()))
}

/** `path?query` with the values of the named query parameters replaced; the rest is kept byte for byte. */
export function redactQuery(target: string, names: ReadonlySet<string>): string {
  const q = target.indexOf('?')
  if (q < 0 || names.size === 0) return target
  const parts = target
    .slice(q + 1)
    .split('&')
    .map((part) => {
      const eq = part.indexOf('=')
      if (eq < 0) return part
      let name = part.slice(0, eq)
      try {
        name = decodeURIComponent(name.replaceAll('+', ' '))
      } catch {}
      return names.has(name.toLowerCase()) ? `${part.slice(0, eq)}=${LOG_REDACTED}` : part
    })
  return `${target.slice(0, q)}?${parts.join('&')}`
}
