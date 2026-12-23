/** What hosts call an app, and each of its services: lowercase letters, digits and dashes, 63 characters at most. */
import { readFileSync } from 'node:fs'
import { basename, join } from 'node:path'

const MAX_LENGTH = 63

/** `s` without its leading and trailing dashes. A loop: `/-+$/` rescans a run of dashes from each one (quadratic). */
function trimDashes(s: string): string {
  let start = 0
  let end = s.length
  while (start < end && s[start] === '-') start++
  while (end > start && s[end - 1] === '-') end--
  return s.slice(start, end)
}

const slug = (s: string): string => trimDashes(s.toLowerCase().replace(/[^a-z0-9-]+/g, '-'))

/** The app's name from its package or folder. */
export function appName(root: string): string {
  let name = basename(root)
  try {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { name?: unknown }
    if (typeof pkg.name === 'string' && pkg.name) name = pkg.name.replace(/^@[^/]+\//, '')
  } catch {
    // No package.json: the folder name.
  }
  return slug(name).slice(0, MAX_LENGTH) || 'fyrqo-app'
}

/** `<app>-<service>`. Of a name that is too long the app's part is cut: the service's tells two of them apart. */
export function serviceName(app: string, service: string): string {
  const own = trimDashes(slug(service).slice(0, MAX_LENGTH))
  const first = trimDashes(app.slice(0, Math.max(0, MAX_LENGTH - own.length - 1)))
  return first ? `${first}-${own}` : own
}
