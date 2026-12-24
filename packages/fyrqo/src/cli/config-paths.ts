/** The paths in a config as requests and routes have them: `/über-uns` is `/%C3%BCber-uns`. */
import { normalizedPath, type PathPattern } from '#config/paths'
import type { FyrqoConfig } from './config.ts'

const address = (path: string): string =>
  normalizedPath(path.replace(/[^!-~]+/g, encodeURIComponent))

const pattern = (path: PathPattern): PathPattern =>
  typeof path === 'string' ? address(path) : { ...path, path: address(path.path) }

/** Options by path. */
function byPath<T>(option: string, rules: Record<string, T>): Record<string, T> {
  const out = new Map<string, T>()
  for (const [path, rule] of Object.entries(rules)) {
    const key = address(path)
    if (out.has(key)) throw new Error(`[fyrqo] ${option}: \`${path}\` is there in two spellings.`)
    out.set(key, rule)
  }
  return Object.fromEntries(out)
}

function i18nPaths(i18n: NonNullable<FyrqoConfig['i18n']>): NonNullable<FyrqoConfig['i18n']> {
  const { pages, unlocalized, neutralPaths } = i18n
  return {
    ...i18n,
    ...(pages ? { pages: byPath('i18n.pages', pages) } : {}),
    ...(unlocalized ? { unlocalized: unlocalized.map(address) } : {}),
    ...(neutralPaths ? { neutralPaths: neutralPaths.map(address) } : {}),
  }
}

/** The config with every rule's path as the address a browser asks for, however it is written. */
export function withAddresses(config: FyrqoConfig): FyrqoConfig {
  const { headers, rules, app, backend, i18n } = config
  const { include, exclude } = backend?.routes ?? {}
  return {
    ...config,
    ...(headers ? { headers: byPath('headers', headers) } : {}),
    ...(rules ? { rules: byPath('rules', rules) } : {}),
    ...(app?.rateLimit
      ? { app: { ...app, rateLimit: byPath('app.rateLimit', app.rateLimit) } }
      : {}),
    ...(backend?.routes
      ? {
          backend: {
            ...backend,
            routes: {
              ...(include ? { include: include.map(pattern) } : {}),
              ...(exclude ? { exclude: exclude.map(pattern) } : {}),
            },
          },
        }
      : {}),
    ...(i18n ? { i18n: i18nPaths(i18n) } : {}),
  }
}
