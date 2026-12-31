/**
 * Response headers from the config (`headers` and `security`), as rules both runtimes and the static adapters apply
 * the same way. The Rust runtime implements `pathMatches` and `applyHeaderRules` identically (crates/fyrqo/src/headers.rs).
 */
import * as d from './defaults.ts'
import { type Env, isPerStage, resolveEnv, type Stage } from './env.ts'
import { pathMatches } from './paths.ts'

/** Headers for the responses whose path matches (`HeaderRule` in @fyrqo/spec). */
export interface HeaderRule {
  /** A base path: `/docs` and every path under it (see `./paths.ts`). `/` and `/*` are every path. */
  path: string
  set?: Record<string, string>
  remove?: string[]
}

/** A rule for a host that serves the files itself: `exact` names one address, without the paths under it. */
export interface FileRule extends HeaderRule {
  exact?: boolean
}

/** `headers` in fyrqo.config.ts: by path, header values; `null` removes a header. */
export type HeadersConfig = Record<string, Record<string, string | null>>

/** CSP directives by name: a list of sources replaces the default one, `false` drops the directive. */
export type CspDirectives = Record<string, string[] | false>

/** `security` in fyrqo.config.ts. Each key is a header; `false` leaves it out. */
export interface SecurityConfig {
  /** `Content-Security-Policy`. `true`: a strict default policy; an object changes its directives. Off by default. In dev it only reports what it would refuse, unless `{ dev: … }` asks for it. */
  csp?: Env<boolean | CspDirectives>
  /** Send `Content-Security-Policy-Report-Only` instead, to try a policy before enforcing it. */
  cspReportOnly?: boolean
  /** A fresh nonce in `script-src` for every rendered page, on every script Fyrqo writes and in `ctx.nonce`. */
  cspNonce?: boolean
  /** Subresource Integrity: `integrity` on every script and stylesheet the build wrote, and an import map for `import()`. */
  sri?: boolean
  /** `Strict-Transport-Security`. Off by default: browsers remember it, so turn it on once HTTPS is there to stay. */
  hsts?: boolean | { maxAge?: number; includeSubDomains?: boolean; preload?: boolean }
  /** `X-Frame-Options` (and CSP `frame-ancestors`). Off by default; `true` is `SAMEORIGIN`. */
  frameOptions?: boolean | 'DENY' | 'SAMEORIGIN'
  /** `Cross-Origin-Opener-Policy`. Off by default; `true` is `same-origin`. */
  crossOriginOpenerPolicy?: boolean | 'same-origin' | 'same-origin-allow-popups' | 'unsafe-none'
  /** `Permissions-Policy`: features by name, with the origins allowed (`[]` for none). Off by default; `true` turns off camera, microphone, geolocation, payment, USB and topics. */
  permissionsPolicy?: boolean | Record<string, string[]>
  /** `Cross-Origin-Resource-Policy`. Off by default; `true` is `same-origin`. */
  crossOriginResourcePolicy?: boolean | 'same-origin' | 'same-site' | 'cross-origin'
  /**
   * `strict`: every option not set takes its strictest value: the CSP with Trusted Types and `base-uri 'none'`,
   * `frameOptions: 'DENY'`, COOP and CORP `same-origin`, `permissionsPolicy`, HSTS with preload, `nosniff`,
   * `Referrer-Policy`, `sri` and `report`.
   */
  preset?: 'strict'
  /** `X-Content-Type-Options`: `'nosniff'` sends it. Not sent by default; `preset: 'strict'` sends it. */
  contentTypeOptions?: 'nosniff' | false
  /** `Referrer-Policy`: a policy sends it. Not sent by default; `preset: 'strict'` sends `strict-origin-when-cross-origin`. */
  referrerPolicy?: string | false
  /**
   * Change reporting (PCI DSS 11.6.1): a response whose scripts or security headers differ from the build's inventory
   * (`security/scripts.json`) is reported once per route and difference, to `securityReport` in `src/hooks.ts`, to
   * this URL (a JSON `POST`), or else the console. `true`: the hook or the console. Off by default and in dev; the
   * strict preset turns it on.
   */
  report?: boolean | string
  /** With `report`: the differences one process remembers, each reported once; past it none new are. Default 1000. */
  reportMaxEntries?: number
  /**
   * Scripts of the app's own that pages may run, for the inventory: a URL (`https://js.example.com/v3`) or an inline
   * script's `sha256-…` → why the page needs it.
   */
  scripts?: Record<string, string>
}

export { pathMatches } from './paths.ts'

/** True if a rule applies to `path`, or to one of several names: its path is a base covering it. */
const ruleMatches = (rule: FileRule, path: string | readonly string[]): boolean =>
  typeof path === 'string'
    ? pathMatches(rule.path, path, rule.exact)
    : path.some((name) => pathMatches(rule.path, name, rule.exact))

/**
 * Which path-specific rules (not `/*`) setting or removing a document policy (`Content-Security-Policy`,
 * `Permissions-Policy`, `Referrer-Policy`...) apply to `path`: their indices, `,`-joined. Pages with
 * different keys are under different policies, so the client router loads them as documents.
 */
export function policyKey(rules: readonly HeaderRule[], path: string): string {
  const policy = (name: string): boolean => /policy(-report-only)?$/i.test(name)
  return rules
    .flatMap((r, i) =>
      r.path !== '/*' &&
      r.path !== '/' &&
      pathMatches(r.path, path) &&
      [...Object.keys(r.set ?? {}), ...(r.remove ?? [])].some(policy)
        ? [i]
        : [],
    )
    .join(',')
}

/**
 * What the rules that match `path` say about each header, by its name in lower case: the value of the last rule that
 * sets it, or `null` when the last rule to name it removes it. `path` can be several: of a request and of the version
 * that answers it, or the names a file goes by.
 */
export function resolveHeaders(
  rules: readonly FileRule[],
  path: string | readonly string[],
): Map<string, string | null> {
  const out = new Map<string, string | null>()
  for (const rule of rules) {
    if (!ruleMatches(rule, path)) continue
    for (const [name, value] of Object.entries(rule.set ?? {})) out.set(name.toLowerCase(), value)
    for (const name of rule.remove ?? []) out.set(name.toLowerCase(), null)
  }
  return out
}

type Said = readonly (readonly [name: string, value: string | null])[]
/** What lists of rules said so far, by which of their rules matched: most lists say the same of every path. */
const said = new WeakMap<readonly FileRule[], Map<string, Said>>()

/** `resolveHeaders`, worked out once for the paths that the same rules match. */
function saidOf(rules: readonly FileRule[], path: string | readonly string[]): Said {
  let matching = ''
  let i = 0
  for (const rule of rules) {
    if (ruleMatches(rule, path)) matching += `${i} `
    i++
  }
  let known = said.get(rules)
  if (!known) {
    known = new Map()
    said.set(rules, known)
  }
  let now = known.get(matching)
  if (!now) {
    now = [...resolveHeaders(rules, path)]
    known.set(matching, now)
  }
  return now
}

/**
 * Applies the rules that match `path` (see `resolveHeaders`) to `headers`, in order; a later rule wins for a header. A
 * header is set when the response lacks it or when the framework set it as a default (`defaults`); headers the app set
 * itself are kept. Removing always applies.
 */
export function applyHeaderRules(
  headers: Headers,
  path: string | readonly string[],
  rules: readonly HeaderRule[],
  defaults?: ReadonlySet<string>,
): void {
  for (const [name, value] of saidOf(rules, path)) {
    if (value === null) headers.delete(name)
    else if (!headers.has(name) || defaults?.has(name)) headers.set(name, value)
  }
}

/**
 * The value of a header as an answer has it: without the spaces and line ends around it. `undefined` when no answer can
 * hold the header: its name is not one word, or its value has a line break or a character past U+00FF in it.
 */
export function headerValue(name: string, value: string): string | undefined {
  try {
    const sent = new Headers([[name, value]]).get(name) ?? ''
    // `Headers` takes the other control characters. Servers refuse to send them.
    return /[^\t -~\u0080-\u00ff]/.test(sent) ? undefined : sent
  } catch {
    return undefined
  }
}

/** `headers` from the config as rules, in the order written. */
export function headerRules(config: HeadersConfig | undefined): Required<HeaderRule>[] {
  return Object.entries(config ?? {}).map(([path, values]) => {
    const set: Record<string, string> = {}
    const remove: string[] = []
    for (const [name, value] of Object.entries(values)) {
      if (value === null) remove.push(name)
      else set[name] = value
    }
    return { path, set, remove }
  })
}

/** Whether the rules hold a policy with `security.cspNonce`'s source, to replace per request. */
export function wantsNonce(rules: readonly HeaderRule[]): boolean {
  return rules.some((r) => Object.values(r.set ?? {}).some((v) => v.includes(d.CSP_NONCE_SOURCE)))
}

/** The policy headers with `nonce` in place of `security.cspNonce`'s source. */
export function applyNonce(headers: Headers, nonce: string): void {
  for (const name of ['content-security-policy', 'content-security-policy-report-only']) {
    const v = headers.get(name)
    if (v?.includes(d.CSP_NONCE_SOURCE))
      headers.set(name, v.replaceAll(d.CSP_NONCE_SOURCE, `'nonce-${nonce}'`))
  }
}

/** `html` (markup Fyrqo wrote, never the page's own) with `nonce` on each script. */
export function withNonce(html: string, nonce: string | undefined): string {
  return nonce ? html.replaceAll('<script', `<script nonce="${nonce}"`) : html
}

/** `'sha256-…'` of an inline script, as CSP wants it. */
export async function scriptHash(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  let bin = ''
  for (const b of new Uint8Array(digest)) bin += String.fromCharCode(b)
  return `'sha256-${btoa(bin)}'`
}

/** The bodies of the inline, executable scripts in an HTML fragment (the config's `head`). */
export function inlineScripts(html: string): string[] {
  const out: string[] = []
  // A script ends at `</script` followed by whitespace, `/` or `>`, as in the HTML parser (`</script >` too).
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script[\s/>]/gi)) {
    const attrs = m[1] ?? ''
    if (/\bsrc\s*=/i.test(attrs)) continue
    const type = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(attrs)?.[1]?.toLowerCase()
    // Data blocks (JSON, JSON-LD) are not run, so CSP does not apply to them.
    if (type && type !== 'module' && type !== 'text/javascript' && type !== 'speculationrules')
      continue
    out.push(m[2] ?? '')
  }
  return out
}

// A plain value is for every stage. A per-stage object chooses where to send it.
function cspFor(s: SecurityConfig, stage: Stage) {
  return isPerStage(s.csp)
    ? resolveEnv(s.csp, stage)
    : (s.csp as boolean | CspDirectives | undefined)
}

// A style element directive takes precedence over style-src. Leave explicit denials,
// nonce-only policies and the default (which also permits style attributes) alone.
function styleTarget(csp: boolean | CspDirectives | undefined) {
  if (!csp || csp === true) return
  const key = csp['style-src-elem'] ? 'style-src-elem' : 'style-src'
  const sources = csp[key]
  if (
    Array.isArray(sources) &&
    sources.includes("'self'") &&
    !sources.includes("'none'") &&
    !sources.includes("'unsafe-inline'")
  )
    return key
}

/** Whether the selected style policy needs hashes for the framework's inline CSS. */
export function hashesStyles(security: SecurityConfig | undefined, stage: Stage): boolean {
  return !!styleTarget(cspFor(resolveSecurity(security), stage))
}

/** The CSP header value, including the hashes for the build's inline scripts and styles. */
export function cspValue(
  directives: CspDirectives | true,
  hashes: readonly string[],
  frameAncestors?: string,
  styleHashes: readonly string[] = [],
): string {
  const policy = new Map<string, string[]>()
  for (const line of d.CSP_DIRECTIVES) {
    const [name = '', ...sources] = line.split(' ')
    policy.set(name, sources)
  }
  if (frameAncestors && (directives === true || !('frame-ancestors' in directives)))
    policy.set('frame-ancestors', [frameAncestors])
  if (directives !== true)
    for (const [name, sources] of Object.entries(directives)) {
      if (sources === false) policy.delete(name)
      else policy.set(name, sources)
    }
  const script = policy.get('script-src')
  if (script) policy.set('script-src', [...new Set([...script, ...hashes])])
  const target = styleTarget(directives)
  if (target && styleHashes.length)
    policy.set(target, [...new Set([...(policy.get(target) ?? []), ...styleHashes])])
  return [...policy].map(([name, sources]) => [name, ...sources].join(' ')).join('; ')
}

/** `security` with `preset` applied: what the options not set stand for. */
export function resolveSecurity(security: SecurityConfig | undefined): SecurityConfig {
  const s = security ?? {}
  if (s.preset !== 'strict') return s
  const strict: CspDirectives = {}
  for (const line of d.STRICT_CSP_DIRECTIVES) {
    const [name = '', ...sources] = line.split(' ')
    strict[name] = sources
  }
  // An object of the app's own changes the strict policy; `true` or nothing is the strict policy as it is.
  const harden = (v: boolean | CspDirectives | undefined): boolean | CspDirectives =>
    v === false ? false : { ...strict, ...(v === true || v === undefined ? {} : v) }
  const own = s.csp
  const csp: Env<boolean | CspDirectives> = isPerStage(own)
    ? {
        ...(own.dev === undefined ? {} : { dev: harden(own.dev) }),
        ...(own.preview === undefined ? {} : { preview: harden(own.preview) }),
        ...(own.production === undefined ? {} : { production: harden(own.production) }),
      }
    : harden(own)
  return {
    contentTypeOptions: d.CONTENT_TYPE_OPTIONS,
    referrerPolicy: d.REFERRER_POLICY,
    frameOptions: 'DENY',
    crossOriginOpenerPolicy: true,
    crossOriginResourcePolicy: true,
    permissionsPolicy: true,
    hsts: { includeSubDomains: true, preload: true },
    sri: true,
    report: true,
    ...s,
    csp,
  }
}

/**
 * `security` as one rule for every path. `hashes` are the CSP hashes of the inline scripts the build writes;
 * in dev the CSP only reports, unless `{ dev: … }` asks for it there.
 */
export function securityRule(
  security: SecurityConfig | undefined,
  stage: Stage,
  hashes: readonly string[],
  styleHashes: readonly string[] = [],
): Required<HeaderRule> {
  const s = resolveSecurity(security)
  const set: Record<string, string> = {}
  if (s.contentTypeOptions) set['X-Content-Type-Options'] = s.contentTypeOptions
  if (s.referrerPolicy) set['Referrer-Policy'] = s.referrerPolicy
  const frame = s.frameOptions === true ? d.FRAME_OPTIONS : s.frameOptions
  if (frame) set['X-Frame-Options'] = frame
  const coop =
    s.crossOriginOpenerPolicy === true ? d.CROSS_ORIGIN_OPENER_POLICY : s.crossOriginOpenerPolicy
  if (coop) set['Cross-Origin-Opener-Policy'] = coop
  const corp =
    s.crossOriginResourcePolicy === true
      ? d.CROSS_ORIGIN_RESOURCE_POLICY
      : s.crossOriginResourcePolicy
  if (corp) set['Cross-Origin-Resource-Policy'] = corp
  if (s.hsts) {
    const h = s.hsts === true ? {} : s.hsts
    set['Strict-Transport-Security'] = [
      `max-age=${h.maxAge ?? d.HSTS_MAX_AGE}`,
      ...((h.includeSubDomains ?? d.HSTS_INCLUDE_SUBDOMAINS) ? ['includeSubDomains'] : []),
      ...((h.preload ?? d.HSTS_PRELOAD) ? ['preload'] : []),
    ].join('; ')
  }
  if (s.permissionsPolicy)
    set['Permissions-Policy'] =
      s.permissionsPolicy === true
        ? d.PERMISSIONS_POLICY.join(', ')
        : Object.entries(s.permissionsPolicy)
            .map(([name, allow]) => `${name}=(${allow.join(' ')})`)
            .join(', ')
  const csp = cspFor(s, stage)
  if (csp) {
    const ancestors = frame === 'DENY' ? "'none'" : frame ? "'self'" : undefined
    // In dev a plain value is tried: the page says what the build would refuse, and nothing is blocked.
    const trial = stage === 'dev' && !isPerStage(s.csp)
    set[
      s.cspReportOnly || trial ? 'Content-Security-Policy-Report-Only' : 'Content-Security-Policy'
    ] = cspValue(csp, s.cspNonce ? [...hashes, d.CSP_NONCE_SOURCE] : hashes, ancestors, styleHashes)
  }
  return { path: '/*', set, remove: [] }
}
