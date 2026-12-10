/**
 * `.fyrqo/types/routes.d.ts`: the route list, written down for the type checker. Module contents
 * are reached through `typeof import()`, so editing a loader never rewrites the file; only adding,
 * removing or renaming route files does.
 */
import { dirname, relative } from 'node:path'
import { compilePattern } from './match.ts'
import { importPath, type ScanResult } from './scan.ts'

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

const urlPattern = (dir: string): string =>
  `/${(dir ? dir.split('/') : []).filter((p) => !/^\(.*\)$/.test(p)).join('/')}`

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
}

/** The text of `routes.d.ts`. */
export function routeTypes(scan: ScanResult, options: RouteTypesOptions): string {
  const mod = (file: string): string =>
    `M<typeof import(${JSON.stringify(importPath(options.outDir, file))})>`
  const routes = new Map<string, string[]>()
  const layouts = new Map<string, string>()
  for (const r of [...scan.routes].sort((a, b) => a.pattern.localeCompare(b.pattern))) {
    // Two groups can serve one URL; the matcher takes the first, and so does the type.
    if (routes.has(r.pattern)) continue
    const fields = [`params: ${paramsType(r.pattern)}`]
    if (r.page) {
      fields.push(`page: ${mod(r.page)}`)
      const ids = r.layouts.map((l) => JSON.stringify(layoutId(options.routesDir, l)))
      fields.push(`layouts: [${ids.join(', ')}]`)
    }
    if (r.endpoint) fields.push(`endpoint: ${mod(r.endpoint)}`)
    routes.set(r.pattern, fields)
    for (const l of r.layouts) {
      const id = layoutId(options.routesDir, l)
      if (layouts.has(id)) continue
      const pattern = urlPattern(folderOf(options.routesDir, l))
      layouts.set(id, `{ params: ${paramsType(pattern)}; module: ${mod(l)} }`)
    }
  }
  let out = `// Written by fyrqo from src/routes${options.channels?.length ? ' and src/channels' : ''}. Do not edit.
export {}
type M<T> = T

declare module '@fyrqo/router' {
  interface Routes {
`
  for (const [id, fields] of routes)
    out += `    ${JSON.stringify(id)}: {\n${fields.map((f) => `      ${f}`).join('\n')}\n    }\n`
  out += '  }\n  interface Layouts {\n'
  for (const id of [...layouts.keys()].sort())
    out += `    ${JSON.stringify(id)}: ${layouts.get(id)}\n`
  out += '  }\n}\n'
  if (options.channels?.length) {
    out += "\ndeclare module '@fyrqo/realtime' {\n  interface Channels {\n"
    for (const c of options.channels) out += `    ${key(c.name)}: ${mod(c.file)}\n`
    out += '  }\n}\n'
  }
  return out
}
