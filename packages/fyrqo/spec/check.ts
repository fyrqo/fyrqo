/**
 * Validates JSON against a type in `schema.json` (used by the spec tests and by the parity script
 * on real build output). Not published: the runtimes trust their own build.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { type Issue, validate } from '@fyrqo/openapi'

type Json = { [key: string]: unknown }
const schema = JSON.parse(readFileSync(join(import.meta.dir, 'schema.json'), 'utf8')) as {
  $defs: Record<string, Json>
}

/** The validator (like Rust's) has no `$ref`: inline the definitions (none are recursive). */
function inline(s: unknown): unknown {
  if (Array.isArray(s)) return s.map(inline)
  if (!s || typeof s !== 'object') return s
  const o = s as Json
  if (typeof o.$ref === 'string') {
    const { $ref, ...site } = o
    return { ...(inline(schema.$defs[$ref.replace('#/$defs/', '')]) as Json), ...site }
  }
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, inline(v)]))
}

/** Issues of `value` against the spec type `name`. */
export function issues(name: string, value: unknown): Issue[] {
  const def = schema.$defs[name]
  if (!def) throw new Error(`spec: no type ${name}`)
  return validate(inline(def) as Json, value).issues
}

/** The files `fyrqo build` writes to `dist/server`, and the spec type of each (maps: per value). */
const FILES: Record<string, { type: string; map?: boolean }> = {
  'options.json': { type: 'AppOptions' },
  'manifest.json': { type: 'ClientManifest' },
  'serve.json': { type: 'ServeOptions' },
  'operations.json': { type: 'Operation', map: true },
  'channels.json': { type: 'ContractSchemas', map: true },
}

/** Checks every build file present in `serverDir`; returns `file: path message` lines. */
export function checkBuild(serverDir: string): string[] {
  const out: string[] = []
  for (const [file, { type, map }] of Object.entries(FILES)) {
    const path = join(serverDir, file)
    if (!existsSync(path)) continue
    const value = JSON.parse(readFileSync(path, 'utf8')) as Json
    const entries = map ? Object.entries(value) : [['', value] as const]
    for (const [key, v] of entries)
      for (const i of issues(type, v))
        out.push(`${file}${key ? ` [${key}]` : ''}: ${i.path || '/'} ${i.message}`)
  }
  return out
}
