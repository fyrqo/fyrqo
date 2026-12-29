/** `fyrqo build --runtime duoryn` (RFC 0046): the server in Duoryn, with the app's JavaScript or its Rust server beside it. */
import { copyFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, extname, join, relative } from 'node:path'
import { bunEntry } from '#adapters/utils/bun'
import { builtEndpoints } from '#adapters/utils/endpoints'
import { BODY_LIMIT, LANG, REQUEST_TIMEOUT } from '#config/defaults'
import {
  DUORYN_BODY_LIMIT,
  DUORYN_FILE_TABLE,
  DUORYN_FRONT,
  DUORYN_MOST_WORKERS,
  DUORYN_PROGRAM,
  DUORYN_SOCKET_ENV,
  DUORYN_WAITING_MOST,
} from '#config/defaults-duoryn'
import { operationSchemas } from '#openapi'
import { fileTable } from '#serve/duoryn-files'
import { pagesAhead } from '#server/document'
import type { Adapter, ResolvedConfig } from './config.ts'
import { checkServerCompiler } from './duo-compiler.ts'
import { sayingGiven } from './duo-given.ts'
import { type BuiltRoutes, duoRoutes, type Stay } from './duo-routes.ts'
import { publicEnv } from './env.ts'
import { duoryn } from './languages/duoryn.ts'
import { placeOf } from './languages/hosts.ts'
import { leads } from './languages/matrix.ts'
import { builtOptions } from './run-build.ts'

/** Fails where a server in Duoryn does not run, or its compiler makes none, before anything is built. */
export async function checkDuorynServer(config: ResolvedConfig): Promise<void> {
  const why = leads(duoryn, placeOf(config))
  if (why)
    throw new Error(
      `[fyrqo] No server in Duoryn: ${why}. With \`--runtime ts\` or \`--runtime rust\` the app runs there, and its \`.duo\` files in the form that is there for them.`,
    )
  await checkServerCompiler(config)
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

/** The routes that somebody else has to answer, where the program sends what the build has made of others. */
export function withoutMade(stays: readonly Stay[], made: readonly string[]): Stay[] {
  const paths = new Set(made)
  return stays.filter(({ pattern }) => !paths.has(pattern))
}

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
 * Compiles the program of the app whose server bundle is `serverEntry` and whose pages at `prerendered` are files, and
 * says what it answers. The config's runtime is that of the server behind it. It gives what makes the app's JavaScript say
 * the constants that only it can work out.
 */
export async function buildDuoryn(
  config: ResolvedConfig,
  serverEntry: string,
  prerendered: readonly string[],
  log: (m: string) => void,
): Promise<ReturnType<typeof sayingGiven> | undefined> {
  const started = performance.now()
  const dir = dirname(serverEntry)
  const rust = config.backend.runtime === 'rust'
  const rest = rust ? 'The Rust server' : 'JavaScript'
  const now = `?duoryn=${Date.now()}`
  const { serverHooks }: Pick<BuiltRoutes, 'serverHooks'> = await import(join(dir, 'app.js') + now)
  const built: BuiltRoutes = await import(serverEntry + now)
  const app = { ...built, serverHooks }
  const { around, may, stays, files, ...more } = duoRoutes(config, app)
  const { limits } = config.server
  const own = config.duoryn?.workers
  const workers = own && Math.min(own, DUORYN_MOST_WORKERS)
  const waiting = config.duoryn?.waiting
  const paged = app.routes.some(({ page }) => page)
  // It loads the type checker, which no other build has.
  const { buildDuoServer } = await import('./duo-server.ts')
  const server = await buildDuoServer(config, {
    patterns: app.routes.map(({ pattern }) => pattern),
    routes: may,
    operations: operationSchemas(app.routes, config.api.validateResponses),
    files,
    bodyLimit: Math.min(limits?.bodyBytes ?? BODY_LIMIT, DUORYN_BODY_LIMIT),
    timeout: limits?.requestTimeout ?? REQUEST_TIMEOUT,
    calls: config.server.fetch,
    lang: config.app?.lang ?? LANG,
    env: {
      ...publicEnv(config.env, process.env),
      dev: false,
      form: config.service?.form?.name,
    },
    ...more,
    paged,
    gives: !rust,
    ahead: paged && pagesAhead(app.options ?? {}),
    workers,
    waiting: waiting && Math.min(waiting, DUORYN_WAITING_MOST),
    behind: rust
      ? { name: 'the Rust server', start: `server/${config.rust.binary}` }
      : { name: "the app's JavaScript", start: 'bun index.js' },
  })
  const to = join(dir, rust ? DUORYN_FRONT : DUORYN_PROGRAM)
  copyFileSync(server.file, to)
  const size = (statSync(to).size / 1024).toFixed(0)
  const ms = Math.round(performance.now() - started)
  log(`server in Duoryn → ${relative(config.root, to)} (${size} KB, ${ms} ms)`)
  const itself = files ? ', and sends the files of the app' : ''
  log(`Duoryn answers ${server.answers.join(', ') || 'no route itself'}${itself}`)
  const all = [...around, ...(server.around ? [server.around] : [])]
  if (all.length)
    log(
      `${rest} answers all routes, as this holds for every request: ${all.join(', ')}. The server in Duoryn only passes them on, so \`--runtime ${rust ? 'rust' : 'ts'}\` answers them faster`,
    )
  else {
    const sends = files && more.made
    // An endpoint's file has a type of its own, which the program knows by the ending alone.
    const answers = Object.keys(builtEndpoints(dir)).filter((name) => extname(name))
    const own = [...withoutMade(stays, sends ? [...prerendered, ...answers] : []), ...server.stays]
    if (own.length) log([`${rest} answers`, ...listed(own)].join('\n'))
    if (server.losses.length)
      log(
        [
          `Duoryn answers these too, up to what it has no form for. ${rest} answers a request that gets there`,
          ...server.losses.map((place) => `  ${place}`),
        ].join('\n'),
      )
  }
  return server.given.length ? sayingGiven(server.given) : undefined
}
