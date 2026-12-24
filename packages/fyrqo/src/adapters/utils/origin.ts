/**
 * Where a build says its pages are. A prerendered page reads it as its `url`, and what the page makes of it (a canonical
 * link, a link to share) is in its file for good.
 */
import { PRERENDER_ORIGIN } from '#config/defaults-hosts'
import { firstOf } from '#config/text'

/** The origin the site runs at, by the first setting that names it. */
export function siteOrigin(...named: readonly (string | undefined)[]): string | undefined {
  const site = named.find(Boolean)
  if (!site) return undefined
  // `acme.dev` is a path to a URL parser, and `acme.dev:443` a protocol.
  if (!URL.canParse(site) || !/^https?:/i.test(new URL(site).protocol))
    throw new Error(
      `[fyrqo] the address of the site needs its protocol: "https://…", not "${site}"`,
    )
  return new URL(site).origin
}

/** The address a build asks for a page at. `site`: `siteOrigin`, if the config has one. */
export function buildAddress(path: string, site?: string): string {
  // Absolute: the host of a language (`i18n` with `domain` routing), reached as the site is.
  if (path.startsWith('http'))
    return site?.startsWith('https:') ? path.replace(/^http:/, 'https:') : path
  return (site ?? PRERENDER_ORIGIN) + path
}

/** Jobs for the app's binary, which asks for a path at the build's own origin itself. */
export const jobsAt = <J extends { path: string }>(
  jobs: readonly J[],
  site: string | undefined,
): readonly J[] =>
  site ? jobs.map((job) => ({ ...job, path: buildAddress(job.path, site) })) : jobs

/** The build's own origin in an address, or in one inside another (`?u=http%3A%2F%2Flocalhost%2Fshare`). */
const LOCAL = /http(?::\/\/|%3A%2F%2F)localhost(?![\w.:-]|%3A)/i

/** Whether an attribute of the page holds the origin a build uses when it does not know the site's. */
export function holdsLocalhost(html: string): boolean {
  if (!html.includes('localhost')) return false
  // The props of an island (`data-p`) have the page's `url` among them, whether it reads it or not.
  for (const [, name, value = ''] of html.matchAll(/ ([\w:-]+)="([^"]*)"/g))
    if (name !== 'data-p' && LOCAL.test(value)) return true
  return false
}

/** Names the pages that hold it. `setting`: what tells the build where the site runs. */
export function sayLocalhost(
  pages: readonly string[],
  setting: string,
  log: (message: string) => void,
): void {
  if (pages.length === 0) return
  log(
    `warning: links or tags of these prerendered pages point to ${PRERENDER_ORIGIN}, which is what \`url\` says while the build does not know where the site runs. Set ${setting}, or write the address of the site in them: ${firstOf(pages)}`,
  )
}
