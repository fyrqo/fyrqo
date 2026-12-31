/** `_redirects` of the app (`public/_redirects`), which Cloudflare Pages and Netlify read: what a build can say of it. */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { firstOf } from '#config/text'

interface Rule {
  from: string
  to: string
  /** What stands after the target: `301`, `200!`, `Country=au,nz`. */
  rest: string[]
  /** Only for some requests: of a country, a language, or with a query. */
  some: boolean
}

const isTarget = (part: string): boolean => /^(?:\/|https?:)/i.test(part)

/** One rule per line: its address, on Netlify what the query must hold, its target, a status and conditions. */
function rulesOf(text: string): Rule[] {
  return text.split('\n').flatMap((line) => {
    const [from = '', ...parts] = line.trim().split(/\s+/)
    const at = parts.findIndex(isTarget)
    const to = parts[at]
    if (from.startsWith('#') || to === undefined) return []
    const rest = parts.slice(at + 1)
    return [{ from, to, rest, some: at > 0 || rest.some((part) => part.includes('=')) }]
  })
}

/** Whether an address is one that the rule is for: `*` stands for any rest, `:name` for a part of the path. */
function matches({ from }: Rule, address: string): boolean {
  const pattern = from
    .split(/(\*|:[A-Za-z]\w*)/)
    .map((part, i) =>
      i % 2 === 0 ? part.replace(/[.+?^${}()|[\]\\]/g, '\\$&') : part === '*' ? '.*' : '[^/]+',
    )
  return new RegExp(`^${pattern.join('')}$`).test(address)
}

/** Whether a static host has something at a path, by the names it looks for. */
function found(dir: string, path: string): boolean {
  let name = path.replace(/^\/+|\/+$/g, '')
  try {
    name = decodeURIComponent(name)
  } catch {
    // Not an encoded name: a file may have it as it is.
  }
  return [name, `${name}.html`, join(name, 'index.html')].some((file) => {
    const at = join(dir, file)
    return existsSync(at) && statSync(at).isFile()
  })
}

/** What a host itself answers: Netlify's functions and images, Cloudflare's own paths. */
const HOSTS_OWN = /^\/(?:\.netlify|cdn-cgi)\//

/**
 * Names the rules of `dir`'s `_redirects` that do not work as they stand: with a target that the build has not, and
 * those for the address of a page. `addresses`: what the build has written, as it is asked for.
 */
export function sayRedirects(
  dir: string,
  addresses: readonly string[],
  log: (message: string) => void,
): void {
  const file = join(dir, '_redirects')
  if (!existsSync(file)) return
  const rules = rulesOf(readFileSync(file, 'utf8'))
  const lost = rules.filter(({ to }) => {
    const [path = ''] = to.split(/[?#]/)
    if (!/^\/(?!\/)/.test(path) || /[*]|\/:[A-Za-z]/.test(path) || HOSTS_OWN.test(path))
      return false
    return !found(dir, path) && !rules.some((other) => matches(other, path))
  })
  if (lost.length > 0)
    log(
      `warning: static: these rules of _redirects lead to an address that the build has no file for: ${firstOf(lost.map(({ from, to }) => `${from} → ${to}`))}`,
    )
  // With `200` the visitor gets the target's page at this address: a single-page app sends all of them to one.
  const covers = rules.filter(
    ({ rest, some }) => !some && !rest.some((part) => /^200|!$/.test(part)),
  )
  const covered = covers.flatMap((rule) => {
    const pages = addresses.filter((address) => matches(rule, address))
    return pages.length > 0 ? [`${rule.from} (${firstOf(pages, 3)})`] : []
  })
  if (covered.length > 0)
    log(
      `warning: static: these rules of _redirects are for the address of a page: ${firstOf(covered)}. Cloudflare Pages follows the rule and never shows the page, Netlify shows the page and never follows the rule`,
    )
}
