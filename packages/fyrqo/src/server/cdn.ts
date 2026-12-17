/**
 * Purging a CDN by tag (RFC 0019 §7), only when the app asks: `revalidateTag()` drops the server's copies and, with
 * `app.cdn: { host }`, the CDN's too, through that host's purge API (Cloudflare, Vercel, Netlify), or with `cdn` in
 * src/hooks.ts, through the app's own purge (any CDN). The answers of routes with `revalidate.tags` then carry the
 * tag header, so the CDN knows what to drop. A built-in host's credentials come from the environment, named by
 * `app.cdn.env` or the defaults. A failed purge is logged, never thrown: the server's copies are gone either way.
 * The Rust runtime does the same for the built-in hosts (crates/fyrqo/src/cdn.rs).
 */
import * as d from '#config/defaults'
import type * as Spec from '#spec'
import { fetch } from './outbound.ts'

/** `cdn` in src/hooks.ts: the app's own purge by tag, for any CDN (TypeScript runtime only). */
export interface CdnPurge {
  /** Drops the CDN's copies of these tags. A rejection is logged, never thrown. */
  purge: (tags: readonly string[]) => Promise<void>
  /** The response header that tags the answers of routes with `revalidate.tags` (`Surrogate-Key`…). None without it. */
  tagHeader?: string
}

/** Runs the app's own purge of `tags`. Resolves whatever happens: a failure is logged (`log`). */
export async function purgeOwn(
  cdn: CdnPurge,
  tags: readonly string[],
  log: (message: string) => void = (m) => console.error(m),
): Promise<void> {
  if (tags.length === 0) return
  try {
    await cdn.purge(tags)
  } catch (e) {
    log(
      `[fyrqo] CDN purge of ${tags.join(', ')} failed: ${e instanceof Error ? e.message : String(e)}`,
    )
  }
}

/** The header that tags an answer in the host's CDN. */
export function cdnTagHeader(cdn: Spec.CdnOptions): string {
  if (cdn.tagHeader) return cdn.tagHeader
  if (cdn.host === 'vercel') return d.CDN_VERCEL_TAG_HEADER
  if (cdn.host === 'netlify') return d.CDN_NETLIFY_TAG_HEADER
  return d.CDN_CLOUDFLARE_TAG_HEADER
}

/** `response` with its tags in `header`, unless the handler set it (a copy when its headers can't change). */
export function withCdnTags(response: Response, header: string, tags: readonly string[]): Response {
  if (response.headers.has(header) || response.status === 101) return response
  try {
    response.headers.set(header, tags.join(','))
    return response
  } catch {
    const copy = new Response(response.body, response)
    copy.headers.set(header, tags.join(','))
    return copy
  }
}

/** The purge call for `tags`: its URL and JSON body, or what is missing to make it. */
export function purgeRequest(
  cdn: Spec.CdnOptions,
  tags: readonly string[],
  env: (name: string) => string | undefined,
): { url: string; token: string; body: unknown } | { missing: string[] } {
  const read = (own: string | undefined, fallback: string): [string, string | undefined] => {
    const name = own ?? fallback
    return [name, env(name)]
  }
  const missing: string[] = []
  const need = ([name, value]: [string, string | undefined]): string => {
    if (!value) missing.push(name)
    return value ?? ''
  }
  const e = cdn.env ?? {}
  if (cdn.host === 'vercel') {
    const token = need(read(e.token, d.CDN_VERCEL_TOKEN_ENV))
    const project = need(read(e.project, d.CDN_VERCEL_PROJECT_ENV))
    // A personal account has no team.
    const [, team] = read(e.team, d.CDN_VERCEL_TEAM_ENV)
    const query = new URLSearchParams({
      projectIdOrName: project,
      ...(team ? { teamId: team } : {}),
    })
    if (missing.length > 0) return { missing }
    return { url: `${d.CDN_PURGE_VERCEL}?${query}`, token, body: { tags } }
  }
  if (cdn.host === 'netlify') {
    const token = need(read(e.token, d.CDN_NETLIFY_TOKEN_ENV))
    const site = need(read(e.site, d.CDN_NETLIFY_SITE_ENV))
    if (missing.length > 0) return { missing }
    return { url: d.CDN_PURGE_NETLIFY, token, body: { site_id: site, cache_tags: tags } }
  }
  const token = need(read(e.token, d.CDN_CLOUDFLARE_TOKEN_ENV))
  const zone = need(read(e.zone, d.CDN_CLOUDFLARE_ZONE_ENV))
  if (missing.length > 0) return { missing }
  const url = d.CDN_PURGE_CLOUDFLARE.replace('{zone}', encodeURIComponent(zone))
  return { url, token, body: { tags } }
}

/**
 * Purges `tags` from the host's CDN. Resolves whatever happens: a missing credential or a failed call is logged
 * (`log`, the console by default) and the request that asked goes on.
 */
export async function purgeCdn(
  cdn: Spec.CdnOptions,
  tags: readonly string[],
  env: (name: string) => string | undefined,
  log: (message: string) => void = (m) => console.error(m),
): Promise<void> {
  if (tags.length === 0) return
  const call = purgeRequest(cdn, tags, env)
  if ('missing' in call) {
    log(`[fyrqo] CDN purge (${cdn.host}) skipped: set ${call.missing.join(' and ')}`)
    return
  }
  try {
    const res = await fetch(call.url, {
      method: 'POST',
      headers: { authorization: `Bearer ${call.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(call.body),
    })
    if (!res.ok)
      log(
        `[fyrqo] CDN purge (${cdn.host}) of ${tags.join(', ')} failed: ${res.status} ${await res.text()}`,
      )
  } catch (e) {
    log(
      `[fyrqo] CDN purge (${cdn.host}) of ${tags.join(', ')} failed: ${e instanceof Error ? e.message : String(e)}`,
    )
  }
}

/** The `cache()` plugin's CDN purge on the server (RFC 0031 §1): only an app with `cdn` bundles the hosts' APIs. */
export const cdnCode = { tagHeader: cdnTagHeader, purge: purgeCdn }
