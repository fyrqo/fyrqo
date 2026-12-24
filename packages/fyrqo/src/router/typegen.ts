/**
 * `.fyrqo/types/routes.d.ts`: the route list, written down for the type checker. Module contents
 * are reached through `typeof import()`, so editing a loader never rewrites the file; only adding,
 * removing or renaming route files does.
 */
import { dirname, relative } from 'node:path'
import { compilePattern } from './match.ts'
import { importPath, type RouteFile, type ScanResult, urlPattern } from './scan.ts'

/** A param of a pattern, as the matcher fills it in. */
export interface PatternParam {
  name: string
  /** `[x]`: always set; `[[x]]`: left out when absent; `[...x]`: `''` when absent. */
  kind: 'required' | 'optional' | 'rest'
}

/** The params of a pattern, read from `compilePattern` so the two can never disagree. */
export function patternParams(pattern: string): PatternParam[] {
  const { keys, score } = compilePattern(pattern)
  const out: PatternParam[] = []
  let k = 0
  for (const s of score) {
    if (s === 3) continue
    const name = keys[k++] as string
    out.push({ name, kind: s === 1 ? 'rest' : s === 1.5 ? 'optional' : 'required' })
  }
  return out
}

/** The folder of a route file under `routesDir`, `''` for the root. */
const folderOf = (routesDir: string, file: string): string => {
  const rel = relative(routesDir, dirname(file)).split('\\').join('/')
  return rel === '.' ? '' : rel
}

/** A layout's id: its folder as a pattern, with route groups kept (`/`, `/(app)`, `/blog`). */
export const layoutId = (routesDir: string, file: string): string => `/${folderOf(routesDir, file)}`

const key = (k: string): string => (/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k))

function paramsType(pattern: string): string {
  const params = patternParams(pattern)
  if (params.length === 0) return '{}'
  return `{ ${params.map((p) => `${key(p.name)}${p.kind === 'optional' ? '?' : ''}: string`).join('; ')} }`
}

export interface RouteTypesOptions {
  /** `src/routes`. */
  routesDir: string
  /** The folder the file is written to (`.fyrqo/types`); imports are relative to it. */
  outDir: string
  /** `src/channels/<name>.ts`. */
  channels?: { name: string; file: string }[]
  /** `src/jobs/<name>.ts`: `ctx.jobs.send()` is typed by them. */
  jobs?: { name: string; file: string }[]
  /** `src/hooks.ts`, when the app has one: the locals its `before` hooks return type `ctx.locals`. */
  hooks?: string
}

/** The layouts whose hooks run for a route: an endpoint alone draws none, and has the hooks of those above it. */
const typedLayouts = (r: RouteFile): readonly string[] => r.ruleLayouts ?? r.layouts

/** The text of `routes.d.ts`. */
export function routeTypes(scan: ScanResult, options: RouteTypesOptions): string {
  return mergedRouteTypes([{ scan, options }])
}

/**
 * The text of `routes.d.ts` for several route folders (services, RFC 0031 §3), written into one `outDir`: a route,
 * layout, channel or job with different owners is available only in each service's generated project.
 */
export function mergedRouteTypes(
  parts: readonly { scan: ScanResult; options: RouteTypesOptions }[],
): string {
  const routes = new Map<string, string[]>()
  const layouts = new Map<string, string>()
  const channels = new Map<string, string>()
  const jobs = new Map<string, string>()
  // Remove ambiguous keys only from the combined registry. Two groups within one service
  // still use matcher order. Reusing exactly the same module in two apps is unambiguous.
  const owners = new Map<string, string>()
  const ambiguous = new Set<string>()
  function claim(id: string, file: string) {
    if (owners.has(id) && owners.get(id) !== file) ambiguous.add(id)
    owners.set(id, file)
  }
  let hooks: string | undefined
  for (const { scan, options } of parts) {
    const mod = (file: string): string =>
      `M<typeof import(${JSON.stringify(importPath(options.outDir, file))})>`
    if (parts.length > 1) {
      for (const r of scan.routes) {
        claim(`route:${r.pattern}`, options.routesDir)
        for (const l of typedLayouts(r)) claim(`layout:${layoutId(options.routesDir, l)}`, l)
      }
      for (const c of options.channels ?? []) claim(`channel:${c.name}`, c.file)
      for (const j of options.jobs ?? []) claim(`job:${j.name}`, j.file)
      if (options.hooks) claim('hooks', options.hooks)
    }
    for (const r of [...scan.routes].sort((a, b) => a.pattern.localeCompare(b.pattern))) {
      // Two groups can serve one URL; the matcher takes the first, and so does the type.
      const fields = [`params: ${paramsType(r.pattern)}`]
      if (r.page) fields.push(`page: ${mod(r.page)}`)
      // Outermost first: their `before` hooks type the route's `ctx.locals`, and `LayoutProps` reads them.
      const above = typedLayouts(r)
      const ids = above.map((l) => JSON.stringify(layoutId(options.routesDir, l)))
      fields.push(`layouts: [${ids.join(', ')}]`)
      if (r.endpoint) fields.push(`endpoint: ${mod(r.endpoint)}`)
      if (!routes.has(r.pattern)) routes.set(r.pattern, fields)
      above.forEach((l, i) => {
        const id = layoutId(options.routesDir, l)
        if (layouts.has(id)) return
        const pattern = urlPattern(folderOf(options.routesDir, l))
        const chain = ids.slice(0, i + 1).join(', ')
        layouts.set(
          id,
          `{ params: ${paramsType(pattern)}; module: ${mod(l)}; layouts: [${chain}] }`,
        )
      })
    }
    for (const c of options.channels ?? [])
      if (!channels.has(c.name)) channels.set(c.name, mod(c.file))
    for (const j of options.jobs ?? []) if (!jobs.has(j.name)) jobs.set(j.name, mod(j.file))
    if (options.hooks && hooks === undefined) hooks = mod(options.hooks)
  }
  for (const id of routes.keys()) if (ambiguous.has(`route:${id}`)) routes.delete(id)
  for (const id of layouts.keys()) if (ambiguous.has(`layout:${id}`)) layouts.delete(id)
  for (const id of channels.keys()) if (ambiguous.has(`channel:${id}`)) channels.delete(id)
  for (const id of jobs.keys()) if (ambiguous.has(`job:${id}`)) jobs.delete(id)
  if (ambiguous.has('hooks')) hooks = undefined
  const sources = [
    'src/routes',
    ...(channels.size ? ['src/channels'] : []),
    ...(jobs.size ? ['src/jobs'] : []),
    ...(hooks ? ['src/hooks.ts'] : []),
  ]
  const from =
    parts.length > 1
      ? "the services' routes"
      : sources.length > 1
        ? `${sources.slice(0, -1).join(', ')} and ${sources.at(-1)}`
        : sources[0]
  let out = `// Written by fyrqo from ${from}. Do not edit.
export {}
type M<T> = T

declare module 'fyrqo/router' {
  interface Routes {
`
  for (const [id, fields] of routes)
    out += `    ${JSON.stringify(id)}: {\n${fields.map((f) => `      ${f}`).join('\n')}\n    }\n`
  out += '  }\n  interface Layouts {\n'
  for (const id of [...layouts.keys()].sort())
    out += `    ${JSON.stringify(id)}: ${layouts.get(id)}\n`
  out += '  }\n'
  if (hooks) out += `  interface HooksFile {\n    module: ${hooks}\n  }\n`
  out += '}\n'
  if (channels.size) {
    out += "\ndeclare module 'fyrqo/realtime' {\n  interface Channels {\n"
    for (const [name, m] of channels) out += `    ${key(name)}: ${m}\n`
    out += '  }\n}\n'
  }
  if (jobs.size) {
    out += "\ndeclare module 'fyrqo/jobs' {\n  interface JobRegistry {\n"
    for (const [name, m] of jobs) out += `    ${key(name)}: ${m}\n`
    out += '  }\n}\n'
  }
  return out
}

/**
 * The text of `channels.ts`: every channel's module compared with its own contract. A module of its own, not a
 * declaration file, since most apps leave the errors in those out (`skipLibCheck`). `undefined` without a channel.
 */
export function channelChecks(outDir: string, files: readonly string[]): string | undefined {
  if (files.length === 0) return undefined
  const checks = files.map((file, i) => {
    const mod = `typeof import(${JSON.stringify(importPath(outDir, file))})`
    return `export type Channel${i + 1} = Exports<ChannelFunctions<${mod}>, ${mod}>\n`
  })
  return `// Written by fyrqo from src/channels. Do not edit.
import type { ChannelFunctions } from 'fyrqo/realtime'

// An error below is one in the channel it names: a function its \`contract\` asks for is missing there, or differs.
type Exports<Wanted, Module extends Wanted> = Module

${checks.join('')}`
}

/**
 * One service's endpoints for `Services` (RFC 0031 §3): each endpoint route's params and module, by route id, as
 * `ServiceApi` of `fyrqo/client` reads them. Module contents are reached through `typeof import()`.
 */
export function serviceEndpoints(scan: ScanResult, outDir: string, indent: string): string {
  const seen = new Set<string>()
  const lines: string[] = []
  for (const r of [...scan.routes].sort((a, b) => a.pattern.localeCompare(b.pattern))) {
    if (!r.endpoint || seen.has(r.pattern)) continue
    seen.add(r.pattern)
    const mod = `typeof import(${JSON.stringify(importPath(outDir, r.endpoint))})`
    lines.push(
      `${indent}  ${JSON.stringify(r.pattern)}: { params: ${paramsType(r.pattern)}; endpoint: ${mod} }`,
    )
  }
  return lines.length ? `{\n${lines.join('\n')}\n${indent}}` : '{}'
}

const RUST_KEYWORDS = new Set(
  'as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self static struct super trait true type unsafe use where while abstract become box do final gen macro override priv try typeof unsized virtual yield'.split(
    ' ',
  ),
)

/** A param as a Rust field: snake_case, `r#` for keywords. */
function rustField(name: string): string {
  const snake = name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9_]/g, '_')
    .toLowerCase()
  const ident = /^[0-9]/.test(snake) ? `_${snake}` : snake
  return RUST_KEYWORDS.has(ident) ? `r#${ident}` : ident
}

/** A route's Rust type name: `/blog/[slug]` → `BlogSlug`, `/` → `Index`. */
export function rustRouteName(pattern: string): string {
  const words = pattern.split(/[^A-Za-z0-9]+/).filter(Boolean)
  const name = words.map((w) => w.slice(0, 1).toUpperCase() + w.slice(1)).join('')
  if (!name) return 'Index'
  return /^[0-9]/.test(name) ? `R${name}` : name
}

/**
 * `.fyrqo/rust/routes.rs`, included by `fyrqo::routes!()`: a type per route id implementing
 * `fyrqo::router::Route`, its params struct, and `href` (`fyrqo::router::build_path`).
 */
export function routesRs(scan: ScanResult): string {
  const seen = new Set<string>()
  const used = new Set<string>()
  let out = `// Written by fyrqo from src/routes. Do not edit.
/// The app's routes (\`src/routes\`): one type per route id.
#[allow(dead_code, clippy::all)]
pub mod routes {
`
  for (const r of [...scan.routes].sort((a, b) => a.pattern.localeCompare(b.pattern))) {
    if (seen.has(r.pattern)) continue
    seen.add(r.pattern)
    let name = rustRouteName(r.pattern)
    for (let i = 2; used.has(name) || used.has(`${name}Params`); i++)
      name = `${rustRouteName(r.pattern)}${i}`
    used.add(name)
    used.add(`${name}Params`)
    const id = JSON.stringify(r.pattern)
    const params = patternParams(r.pattern)
    const fields = params.map((p) => {
      const f = rustField(p.name)
      const rename =
        f.replace(/^r#/, '') === p.name ? '' : `#[serde(rename = ${JSON.stringify(p.name)})] `
      const ty = p.kind === 'optional' ? 'Option<String>' : 'String'
      return { p, f, decl: `${rename}pub ${f}: ${ty}` }
    })
    const args = fields
      .map(({ p, f }) => `${f}: ${p.kind === 'optional' ? 'Option<&str>' : '&str'}`)
      .join(', ')
    const pairs = fields
      .map(({ p, f }) => `(${JSON.stringify(p.name)}, ${p.kind === 'optional' ? f : `Some(${f})`})`)
      .join(', ')
    out += `
    /// \`${r.pattern}\`.
    pub struct ${name};
    impl ::fyrqo::router::Route for ${name} {
        const ID: &'static str = ${id};
        type Params = ${name}Params;
    }
    impl ${name} {
        /// \`${r.pattern}\` with its params filled in.
        pub fn href(${args}) -> String {
            ::fyrqo::router::route_path(${id}, &[${pairs}])
        }
    }
    /// The params of \`${r.pattern}\`.
    #[derive(Debug, Clone, PartialEq, Eq, Default, ::fyrqo::serde::Serialize, ::fyrqo::serde::Deserialize)]
    #[serde(crate = "::fyrqo::serde")]
    pub struct ${name}Params {${fields.length ? `\n${fields.map((f) => `        ${f.decl},`).join('\n')}\n    ` : ''}}
`
  }
  return `${out.replace('pub mod routes {\n\n', 'pub mod routes {\n')}}\n`
}
