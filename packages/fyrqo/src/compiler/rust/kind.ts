/**
 * What a source file is to the app (a route file, the middleware module, a channel, a job, a module), and the parts
 * of a module the scan reads by its shape: a `runtime()` pair's Rust path, a job's `run`.
 */
import { type Node, unwrapTs } from './emit.ts'
import { PortableError } from './errors.ts'
import { isFnNode } from './options.ts'

/** What a source module is, from its file name. */
export type ModuleKind =
  | 'page'
  | 'layout'
  | 'error'
  | 'notFound'
  | 'loading'
  | 'endpoint'
  | 'hooks'
  | 'channel'
  | 'job'
  | 'module'

const ROUTE_FILE = /(^|\/)\+(page|layout|server|404|error|loading)\.(tsx|ts)$/

/** `runtime({ ts: …, rust: 'crate::path' })` → the Rust path. */
export function runtimePair(init: Node | null): string | undefined {
  if (init?.type !== 'CallExpression') return undefined
  const callee = unwrapTs(init.callee)
  if (callee.type !== 'Identifier' || callee.name !== 'runtime') return undefined
  const arg = init.arguments[0] ? unwrapTs(init.arguments[0]) : undefined
  if (arg?.type !== 'ObjectExpression') return undefined
  for (const p of arg.properties) {
    const key = p.key?.name ?? p.key?.value
    const value = p.value ? unwrapTs(p.value) : undefined
    if (key === 'rust' && value?.type === 'Literal' && typeof value.value === 'string')
      return value.value.replace(/-/g, '_')
  }
  return undefined
}

/**
 * What a file is to the app. Route files are known by their name. The middleware module, the channels and the jobs
 * are known by where the app keeps them (`at`); without it, by the default names (`hooks.ts`, `src/channels/`,
 * `src/jobs/`).
 */
export function moduleKind(
  file: string,
  at?: { hooks: string; channels: string; jobs?: string },
): ModuleKind {
  // Windows paths use backslashes: every check below sees / only.
  const posix = (p: string): string => p.split('\\').join('/')
  const path = posix(file)
  const m = ROUTE_FILE.exec(path)
  if (!m) {
    if (at) {
      if (path === posix(at.hooks)) return 'hooks'
      const dir = path.slice(0, path.lastIndexOf('/'))
      if (at.jobs !== undefined && dir === posix(at.jobs)) return 'job'
      return dir === posix(at.channels) ? 'channel' : 'module'
    }
    if (/(^|\/)hooks\.ts$/.test(path)) return 'hooks'
    if (/(^|\/)src\/channels\/[^/]+\.ts$/.test(path)) return 'channel'
    if (/(^|\/)src\/jobs\/[^/]+\.ts$/.test(path)) return 'job'
    return 'module'
  }
  return (
    {
      page: 'page',
      layout: 'layout',
      server: 'endpoint',
      '404': 'notFound',
      error: 'error',
      loading: 'loading',
    } as const
  )[m[2] as 'page']
}

export const rustModName = (id: string): string =>
  `m_${id
    .replace(/\.[jt]sx?$/, '')
    .replace(/\+/g, '_')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase()}`

/** The `run` of `job({ … })`: a method or a function-valued property. */
export function jobRun(d: Node, file: string, source: string): Node | undefined {
  if (d.type !== 'CallExpression') return undefined
  const callee = unwrapTs(d.callee)
  const arg = d.arguments[0] ? unwrapTs(d.arguments[0]) : undefined
  if (callee.type !== 'Identifier' || callee.name !== 'job' || arg?.type !== 'ObjectExpression')
    return undefined
  for (const p of arg.properties) {
    if (p.type !== 'Property' || p.computed || (p.key?.name ?? p.key?.value) !== 'run') continue
    const fn = unwrapTs(p.value)
    if (isFnNode(fn)) return fn
    throw new PortableError(
      'Write `run` in `job({ run(ctx, payload) { … } })` itself to be portable.',
      file,
      source,
      p.start,
    )
  }
  return undefined
}
