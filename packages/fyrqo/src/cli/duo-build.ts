/** `fyrqo build --runtime duoryn` (RFC 0046): the server in Duoryn, with the app's JavaScript or its Rust server beside it. */
import { copyFileSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { bunEntry } from '#adapters/utils/bun'
import { builtEndpoints } from '#adapters/utils/endpoints'
import { BODY_LIMIT, REQUEST_TIMEOUT } from '#config/defaults'
import {
  DUORYN_BODY_LIMIT,
  DUORYN_FILE_TABLE,
  DUORYN_FRONT,
  DUORYN_MOST_WORKERS,
  DUORYN_PROGRAM,
  DUORYN_SOCKET_ENV,
  DUORYN_WORKERS,
} from '#config/defaults-duoryn'
import { operationSchemas } from '#openapi'
import { fileTable } from '#serve/duoryn-files'
import { pagesAhead } from '#server/document'
import type { Adapter, ResolvedConfig } from './config.ts'
import { crateFiles } from './crates.ts'
import { compilerNote } from './duo-compiler.ts'
import { type BuiltRoutes, duoRoutes, headerNames, type Stay } from './duo-routes.ts'
import { duoryn } from './languages/duoryn.ts'
import { placeOf } from './languages/hosts.ts'
import { leads } from './languages/matrix.ts'
import { builtOptions } from './run-build.ts'

/** Fails where a server in Duoryn does not run, before anything is built. */
export function checkDuorynServer(config: ResolvedConfig): void {
  const why = leads(duoryn, placeOf(config))
  if (why)
    throw new Error(
      `[fyrqo] No server in Duoryn: ${why}. With \`--runtime ts\` or \`--runtime rust\` the app runs there, and its \`.duo\` files in the form that is there for them.`,
    )
}

/** Packages the build: `index.js` starts the program and answers what it leaves to JavaScript. */
export const duorynAdapter = (): Adapter => ({
  name: 'fyrqo/adapters/duoryn',
  serverTarget: 'bun',
  build: (ctx) =>
    bunEntry(ctx, 'index.js', {
      from: Bun.resolveSync('#serve/duoryn', import.meta.dir),
      serve: 'serveDuoryn',
      more: `import.meta.dir + '/server/${DUORYN_PROGRAM}'`,
      quiet: DUORYN_SOCKET_ENV,
    }),
})

const listed = (stays: readonly Stay[]): string[] =>
  stays.map(({ pattern, why }) => `  ${pattern}: ${why}`)

/** The Rust code of the app's own crates, when a Rust server is behind the program. */
const cratesBehind = ({ root, backend }: ResolvedConfig): string =>
  (backend.runtime === 'rust' ? crateFiles(root, backend.crate) : [])
    .filter((file) => file.endsWith('.rs'))
    .map((file) => readFileSync(file, 'utf8'))
    .join('\n')

/** Writes which files of the build `outDir` the program sends, for the Rust server that starts it. */
export async function writeFileTable(outDir: string): Promise<void> {
  const files = builtOptions(outDir).static
  const server = join(outDir, 'server')
  const table = files
    ? await fileTable({ ...files, dir: join(outDir, 'client'), endpoints: builtEndpoints(server) })
    : ''
  writeFileSync(join(server, `${DUORYN_FRONT}.${DUORYN_FILE_TABLE}`), table)
}

/**
 * Compiles the program of the app whose server bundle is `serverEntry`, and says what it answers. The config's runtime is
 * that of the server behind it.
 */
export async function buildDuoryn(
  config: ResolvedConfig,
  serverEntry: string,
  log: (m: string) => void,
): Promise<void> {
  const started = performance.now()
  const dir = dirname(serverEntry)
  const rust = config.backend.runtime === 'rust'
  const rest = rust ? 'The Rust server' : 'JavaScript'
  const app: BuiltRoutes = await import(`${serverEntry}?duoryn=${Date.now()}`)
  const { around, may, stays, headers, files } = duoRoutes(config, app)
  const { limits } = config.server
  const workers = Math.min(config.duoryn?.workers ?? DUORYN_WORKERS, DUORYN_MOST_WORKERS)
  const paged = app.routes.some(({ page }) => page)
  // It loads the type checker, which no other build has.
  const { buildDuoServer } = await import('./duo-server.ts')
  const server = await buildDuoServer(config, {
    patterns: app.routes.map(({ pattern }) => pattern),
    routes: may,
    operations: operationSchemas(app.routes),
    set: headers,
    files,
    headers: headerNames(readFileSync(join(dir, 'app.js'), 'utf8'), cratesBehind(config)),
    bodyLimit: Math.min(limits?.bodyBytes ?? BODY_LIMIT, DUORYN_BODY_LIMIT),
    timeout: limits?.requestTimeout ?? REQUEST_TIMEOUT,
    paged,
    ahead: paged && pagesAhead(app.options ?? {}),
    workers,
    behind: rust
      ? { name: 'the Rust server', start: `server/${config.rust.binary}` }
      : { name: "the app's JavaScript", start: 'bun index.js' },
  })
  const to = join(dir, rust ? DUORYN_FRONT : DUORYN_PROGRAM)
  copyFileSync(server.file, to)
  const size = (statSync(to).size / 1024).toFixed(0)
  const ms = Math.round(performance.now() - started)
  log(`server in Duoryn → ${relative(config.root, to)} (${size} KB, ${ms} ms)`)
  const old = await compilerNote(config)
  if (old) console.warn(`  ${old}`)
  const itself = files ? ', and sends the files of the app' : ''
  log(`Duoryn answers ${server.answers.join(', ') || 'no route itself'}${itself}`)
  if (existsSync(config.channelsDir))
    log(
      `The program passes no WebSocket on, so channels go over SSE. Each open stream keeps one of its ${workers} processes busy (\`duoryn.workers\`)`,
    )
  if (around.length)
    log(
      `${rest} answers all routes, as this holds for every request: ${around.join(', ')}. The server in Duoryn only passes them on, so \`--runtime ${config.backend.runtime}\` answers them faster`,
    )
  else {
    const all = [...stays, ...server.stays]
    if (all.length) log([`${rest} answers`, ...listed(all)].join('\n'))
  }
}
