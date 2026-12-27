import {
  type HeaderRule,
  hashesStyles,
  headerRules,
  headerValue,
  scriptHash,
  securityRule,
} from '#config/headers'
import { type BuiltinRules, cacheControlOf } from '#router'
import {
  type AppOptions,
  type Builtin,
  type ClientManifest,
  inlineScriptBodies,
  inlineStyleBodies,
  pageScripts,
} from '#server'
import type { ResolvedConfig } from './config.ts'
import { isStatic } from './languages/hosts.ts'

/**
 * `security` and `headers` from the config as the rules every host applies: the security rule first (with the CSP
 * hashes of every inline script this build writes), then the app's rules in order, then the `headers` of `rules`.
 */
export async function resolveHeaderRules(
  config: Pick<ResolvedConfig, 'security' | 'headers' | 'stage' | 'adapter' | 'backend'> & {
    rules?: Record<string, BuiltinRules>
  },
  manifest: ClientManifest,
  options: AppOptions,
  stage = config.stage,
): Promise<Required<HeaderRule>[]> {
  const hashes = await Promise.all(inlineScriptBodies(manifest, options).map(scriptHash))
  // Static hosts only serve complete prerendered HTML, never a streaming shell.
  const streaming = stage === 'dev' || !isStatic(config)
  const styles = hashesStyles(config.security, stage)
    ? await Promise.all(inlineStyleBodies(manifest, options, streaming).map(scriptHash))
    : []
  const own = headerRules(config.headers)
  const security = (more: readonly string[] = [], style: readonly string[] = []) =>
    securityRule(
      config.security,
      stage,
      [...hashes, ...more],
      styles.length ? [...styles, ...style] : [],
    )
  const everywhere = security()
  const rules = [
    everywhere,
    ...(await documentRules(options.builtins, everywhere, security)),
    ...own,
    ...ruleHeaderRules(config.rules, own),
  ]
  return rules.map((rule) => ({ ...rule, set: sentHeaders(rule) }))
}

/** The scripts written into a page that Fyrqo serves itself. */
export const documentScripts = ({ type, body }: Builtin): string[] =>
  type.startsWith('text/html') ? pageScripts(body).flatMap(({ text }) => text ?? []) : []

/** The policy of each page that Fyrqo serves itself (`apiDocs()`), which has scripts and a style of its own. */
async function documentRules(
  documents: readonly Builtin[] = [],
  everywhere: Required<HeaderRule>,
  security: (scripts: string[], styles: string[]) => Required<HeaderRule>,
): Promise<Required<HeaderRule>[]> {
  const rules = documents.map(async (document) => {
    const scripts = await Promise.all(documentScripts(document).map(scriptHash))
    if (scripts.length === 0) return []
    const style = document.body.split('<style>')[1]?.split('</style>')[0] ?? ''
    const { set, remove } = security(scripts, [await scriptHash(style)])
    const other = Object.entries(set).filter(([name, value]) => everywhere.set[name] !== value)
    return other.length ? [{ path: document.path, set: Object.fromEntries(other), remove }] : []
  })
  return (await Promise.all(rules)).flat()
}

/** What a rule sets, as answers have it. Stops at a header that none can have: every request of its path would fail. */
function sentHeaders({ path, set }: Required<HeaderRule>): Record<string, string> {
  const entries = Object.entries(set).map(([name, value]) => {
    const sent = headerValue(name, value)
    if (sent === undefined)
      throw new Error(
        `[fyrqo] fyrqo.config.ts: the header ${JSON.stringify(name)} for ${path} cannot be sent. Its name has no spaces, and its value is one line of Latin-1 text. It is ${JSON.stringify(value)}`,
      )
    return [name, sent]
  })
  return Object.fromEntries(entries)
}

/**
 * The `headers` of the config's `rules` as header rules, after `before` (the `headers` option, their shorthand).
 * `headers: null` removes, on its paths, every header the rules before it set.
 */
export function ruleHeaderRules(
  rules: Record<string, BuiltinRules> | undefined,
  before: readonly HeaderRule[],
): Required<HeaderRule>[] {
  const names = new Set(before.flatMap((r) => Object.keys(r.set ?? {})))
  const out: Required<HeaderRule>[] = []
  for (const [path, r] of Object.entries(rules ?? {})) {
    if (r.headers === undefined) continue
    if (r.headers === null) {
      out.push({ path, set: {}, remove: [...names] })
      continue
    }
    for (const rule of headerRules({ [path]: r.headers })) {
      for (const name of Object.keys(rule.set)) names.add(name)
      out.push(rule)
    }
  }
  return out
}

/**
 * The `cache` of the config's `rules` as `Cache-Control` rules for the files a host serves itself (prerendered
 * pages, `public/`); the build's own hashed files keep `immutable`. A server answers its routes by the rules
 * themselves: these are for the files.
 */
export function ruleCacheRules(
  rules: Record<string, BuiltinRules> | undefined,
  immutable: { prefix: string; cacheControl: string },
): Required<HeaderRule>[] {
  const out: Required<HeaderRule>[] = Object.entries(rules ?? {}).flatMap(([path, r]) => {
    const value = r.cache === null ? undefined : cacheControlOf(r.cache)
    return value === undefined ? [] : [{ path, set: { 'Cache-Control': value }, remove: [] }]
  })
  if (out.length > 0)
    out.push({
      path: `${immutable.prefix}*`,
      set: { 'Cache-Control': immutable.cacheControl },
      remove: [],
    })
  return out
}
