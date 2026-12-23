/**
 * `src/worker.ts` (RFC 0003 §4): the rest of the Worker next to Fyrqo's `fetch`. Its exports are
 * read with oxc, not by importing it: Durable Object, Workflow and entrypoint classes are
 * re-exported by name, and `queue`, `scheduled`, `email` and `tail` go on the default object.
 */
import { join } from 'node:path'
import { parseSync } from 'oxc-parser'
import { SRC_DIR, WORKER_ENTRY } from '#config/defaults'
import { CLOUDFLARE_CHANNELS_CLASS } from '#config/defaults-hosts'
import { isRecord, records } from '#config/guards'
import { type WranglerConfig, WranglerConfigError } from './config.ts'

/** The Worker handlers `src/worker.ts` may export besides Fyrqo's `fetch`. */
export const HANDLERS = ['queue', 'scheduled', 'email', 'tail'] as const
export type HandlerName = (typeof HANDLERS)[number]

/** What `src/worker.ts` exports. */
export interface WorkerExports {
  /** Classes, re-exported by name (Durable Objects, Workflows, entrypoints). */
  classes: string[]
  /** Handlers, put on the default export. */
  handlers: HandlerName[]
}

interface Node {
  type: string
  [key: string]: unknown
}

/** Whether `v` is a node of oxc's syntax tree, read field by field. */
const isNode = (v: unknown): v is Node => isRecord(v) && typeof v.type === 'string'

/** The Worker's own module as messages name it, where the caller did not say (`src/worker.ts`). */
const DEFAULT_WORKER = `${SRC_DIR}/${WORKER_ENTRY}`

export const isHandler = (name: string): name is HandlerName =>
  (HANDLERS as readonly string[]).includes(name)

/** Reads the exports of `src/worker.ts`; throws on exports Fyrqo can't combine with its own. */
export function scanWorker(source: string, file: string = DEFAULT_WORKER): WorkerExports {
  const parsed = parseSync(file, source, { lang: 'ts', sourceType: 'module' })
  const fatal = parsed.errors.filter((e) => e.severity === 'Error')
  if (fatal.length > 0) throw new WranglerConfigError(`${file}: ${fatal[0]?.message}`)
  const statements: unknown[] = parsed.program.body
  const body = statements.filter(isNode)
  // What each top-level name is, for `export { x }` lists.
  const kinds = new Map<string, 'class' | 'function' | 'other'>()
  for (const node of body) {
    const decl =
      (node.type === 'ExportNamedDeclaration' ? (node.declaration as Node | null) : node) ?? null
    if (!decl) continue
    if (decl.type === 'ClassDeclaration' && decl.id)
      kinds.set((decl.id as { name: string }).name, 'class')
    else if (decl.type === 'FunctionDeclaration' && decl.id)
      kinds.set((decl.id as { name: string }).name, 'function')
    else if (decl.type === 'VariableDeclaration')
      for (const d of decl.declarations as Node[]) {
        const id = d.id as Node
        if (id.type !== 'Identifier') continue
        const init = d.init as Node | null
        const fn = init?.type === 'ArrowFunctionExpression' || init?.type === 'FunctionExpression'
        kinds.set(
          id.name as string,
          init?.type === 'ClassExpression' ? 'class' : fn ? 'function' : 'other',
        )
      }
  }
  const classes: string[] = []
  const handlers: HandlerName[] = []
  const fail = (message: string): never => {
    throw new WranglerConfigError(`${file}: ${message}`)
  }
  const add = (name: string, kind: 'class' | 'function' | 'other' | undefined): void => {
    if (name === 'default')
      fail(
        "no default export: Fyrqo writes the Worker's default export (its `fetch`); export queue, scheduled, email or tail by name",
      )
    if (name === 'fetch') fail("`fetch` is Fyrqo's: put request middleware in src/hooks.ts")
    if (isHandler(name)) {
      if (kind !== 'function' && kind !== undefined)
        fail(`\`${name}\` must be a function (the Worker's ${name} handler)`)
      handlers.push(name)
    } else if (kind === 'class' || (kind === undefined && /^[A-Z]/.test(name))) classes.push(name)
  }
  for (const node of body) {
    if (node.type === 'ExportDefaultDeclaration') add('default', undefined)
    else if (node.type === 'ExportAllDeclaration')
      fail('`export *` hides which classes the Worker has: export them by name')
    else if (node.type === 'ExportNamedDeclaration') {
      if (node.exportKind === 'type') continue
      const decl = node.declaration as Node | null
      if (decl) {
        if (decl.type === 'TSInterfaceDeclaration' || decl.type === 'TSTypeAliasDeclaration')
          continue
        if (decl.type === 'VariableDeclaration')
          for (const d of decl.declarations as Node[]) {
            const id = d.id as Node
            if (id.type === 'Identifier') add(id.name as string, kinds.get(id.name as string))
          }
        else if (decl.id) {
          const name = (decl.id as { name: string }).name
          add(name, kinds.get(name))
        }
        continue
      }
      const from = node.source !== null && node.source !== undefined
      for (const s of (node.specifiers as Node[]) ?? []) {
        if (s.exportKind === 'type') continue
        const local = ((s.local as Node).name ?? (s.local as Node).value) as string
        const exported = ((s.exported as Node).name ?? (s.exported as Node).value) as string
        // Re-exported from another module: its kind is unknown here (a capital means a class).
        add(exported, from ? undefined : kinds.get(local))
      }
    }
  }
  return { classes: [...new Set(classes)].sort(), handlers: [...new Set(handlers)].sort() }
}

/** The crons and the queue of a Worker with jobs. */
export interface WorkerCrons {
  /** The crons Fyrqo added for the jobs: the app's own `scheduled` doesn't get them. */
  crons: string[]
  /** The app's other crons. */
  others?: string[]
  /** The jobs queue the Worker consumes. */
  queue?: string
}

/**
 * The generated Worker entry: Fyrqo's `fetch`, the app's handlers and classes, and the data
 * options for `platformContext`. `__SERVER_ENTRY__` is filled in by the bundler step.
 */
export function workerEntry(
  userWorker: string | undefined,
  exports: WorkerExports,
  extra = '',
  jobs?: WorkerCrons,
): string {
  const lines = [
    'import { handler, options, drivers } from __SERVER_ENTRY__',
    `import { configure } from ${JSON.stringify(join(import.meta.dir, 'runtime.ts'))}`,
  ]
  if (userWorker) {
    lines.push(`import * as user from ${JSON.stringify(userWorker)}`)
    if (exports.classes.length)
      lines.push(`export { ${exports.classes.join(', ')} } from ${JSON.stringify(userWorker)}`)
  }
  if (extra) lines.push(extra)
  lines.push(
    '',
    '// `platformContext()` in src/worker.ts builds ctx.kv / ctx.db from the same options as loaders.',
    'configure({ ...options, drivers })',
    '',
    'export default {',
    '  fetch(request, env, ctx) {',
    '    const response = handler(request, { env, ctx, cf: request.cf })',
    '    // The request ends also when its visitor leaves: others may be waiting for what it began.',
    '    ctx?.waitUntil?.(response.then(() => {}, () => {}))',
    '    return response',
    '  },',
    ...(jobs ? jobHandlers(exports.handlers, jobs) : []),
    ...exports.handlers
      .filter((h) => !jobs || (h !== 'scheduled' && h !== 'queue'))
      .map((h) => `  ${h}: user.${h},`),
    '}',
    '',
  )
  return lines.join('\n')
}

/**
 * The Worker's `scheduled` and `queue` handlers when the app has jobs: a cron tick queues the schedules that are
 * due (the jobs' own cron does; the app's others may), then goes to the app's own `scheduled` unless Fyrqo added that
 * cron; a batch of the jobs queue runs its jobs, any other goes to the app's own `queue`.
 */
function jobHandlers(handlers: string[], jobs: WorkerCrons): string[] {
  const own = (h: string): boolean => handlers.includes(h)
  const jobsCron = jobs.others?.length
    ? `, !${JSON.stringify(jobs.others)}.includes(controller.cron)`
    : ''
  const out = [
    '  scheduled(controller, env, ctx) {',
    '    const platform = { env, ctx }',
    `    ctx.waitUntil(handler.jobs.scheduled(controller.scheduledTime, platform${jobsCron}))`,
  ]
  if (own('scheduled'))
    out.push(
      `    if (!${JSON.stringify(jobs.crons)}.includes(controller.cron)) return user.scheduled(controller, env, ctx)`,
    )
  out.push('  },')
  if (jobs.queue === undefined) {
    if (own('queue')) out.push('  queue: user.queue,')
    return out
  }
  out.push(
    '  queue(batch, env, ctx) {',
    `    if (batch.queue === ${JSON.stringify(jobs.queue)}) return handler.jobs.consume(batch, { env, ctx })`,
    own('queue')
      ? '    return user.queue(batch, env, ctx)'
      : '    throw new Error("[fyrqo] a batch of " + batch.queue + ", which this Worker does not consume")',
    '  },',
  )
  return out
}

/**
 * The dev platform Worker (RFC 0003 §3): `src/worker.ts` alone, run by `wrangler dev` next to
 * `fyrqo dev`, so Durable Objects, queue consumers and crons have real code behind them.
 */
export function platformWorkerEntry(
  userWorker: string,
  exports: WorkerExports,
  data: unknown,
): string {
  const from = JSON.stringify(userWorker)
  return [
    `import { configure } from ${JSON.stringify(join(import.meta.dir, 'runtime.ts'))}`,
    `import * as user from ${from}`,
    ...(exports.classes.length ? [`export { ${exports.classes.join(', ')} } from ${from}`] : []),
    `configure(${JSON.stringify(data === undefined ? {} : { data })})`,
    'export default {',
    "  fetch: () => new Response('fyrqo dev: src/worker.ts', { status: 404 }),",
    ...exports.handlers.map((h) => `  ${h}: user.${h},`),
    '}',
    '',
  ].join('\n')
}

/**
 * Checks the generated config against `src/worker.ts`: a Durable Object or Workflow binding of
 * this Worker names a class it exports, crons have `scheduled`, queue consumers have `queue`.
 */
export function checkWorkerConfig(
  config: WranglerConfig,
  exports: WorkerExports,
  source = 'wrangler config',
  worker: string = DEFAULT_WORKER,
): void {
  const classes = new Set([...exports.classes, CLOUDFLARE_CHANNELS_CLASS])
  const fail = (message: string): never => {
    throw new WranglerConfigError(`${source}: ${message}`)
  }
  const dos = (config.durable_objects as { bindings?: unknown } | undefined)?.bindings
  for (const b of records(dos))
    if (!b.script_name && typeof b.class_name === 'string' && !classes.has(b.class_name))
      fail(
        `durable_objects binding "${String(b.name)}" uses class ${b.class_name}, which ${worker} does not export`,
      )
  for (const w of records(config.workflows))
    if (!w.script_name && typeof w.class_name === 'string' && !classes.has(w.class_name))
      fail(
        `workflow "${String(w.name ?? w.binding)}" uses class ${w.class_name}, which ${worker} does not export`,
      )
  const crons = (config.triggers as { crons?: unknown } | undefined)?.crons
  if (Array.isArray(crons) && crons.length > 0 && !exports.handlers.includes('scheduled'))
    fail(`triggers.crons is set, but ${worker} has no \`scheduled\` export to run them`)
  const consumers = (config.queues as { consumers?: unknown } | undefined)?.consumers
  if (records(consumers).length > 0 && !exports.handlers.includes('queue'))
    fail(`queues.consumers is set, but ${worker} has no \`queue\` export to receive the batches`)
}
