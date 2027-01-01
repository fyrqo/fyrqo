/** `fyrqo build --runtime duoryn` (RFC 0046): the server in Duoryn, with the app's JavaScript or its Rust server beside it. */
import { copyFileSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, extname, join, relative } from 'node:path'
import { bunEntry } from '#adapters/utils/bun'
import { builtEndpoints } from '#adapters/utils/endpoints'
import type { Images } from '#compiler/duoryn'
import { BODY_LIMIT, LANG, REQUEST_TIMEOUT, TRAILING_SLASH } from '#config/defaults'
import {
  DUORYN_BODY_LIMIT,
  DUORYN_FILE_TABLE,
  DUORYN_FRONT,
  DUORYN_MOST_WORKERS,
  DUORYN_PROGRAM,
  DUORYN_SOCKET_ENV,
  DUORYN_WAITING_MOST,
} from '#config/defaults-duoryn'
import { besideSource, pageAt } from '#i18n/resolve'
import { operationSchemas } from '#openapi'
import { fileTable } from '#serve/duoryn-files'
import { pagesAhead } from '#server/document'
import type { ImageOptions } from '#spec'
import type { Adapter, ResolvedConfig } from './config.ts'
import { checkServerCompiler } from './duo-compiler.ts'
import { errorPagesOf } from './duo-error-pages.ts'
import { sayingGiven } from './duo-given.ts'
import { isRoute } from './duo-halves.ts'
import { type BuiltRoutes, duoRoutes, type Stay } from './duo-routes.ts'
import type { DuoServer } from './duo-server.ts'
import { speechOf } from './duo-speech.ts'
import { publicEnv } from './env.ts'
import { describeImage, IMAGE_FILE } from './images/index.ts'
import { duoryn } from './languages/duoryn.ts'
import { placeOf } from './languages/hosts.ts'
import { leads } from './languages/matrix.ts'
import { thisSystem } from './languages/systems.ts'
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

/** The languages whose pages have a file beside that of the source, as no address names them. */
const besideOf = (i18n: ResolvedConfig['i18n']): string[] =>
  i18n && besideSource(i18n) ? i18n.locales.filter((code) => code !== i18n.source) : []

/** Packages the build: `index.js` starts the program and answers what it leaves to JavaScript. */
export const duorynAdapter = (
  { i18n }: Pick<ResolvedConfig, 'i18n'>,
  /** Whether the program answers every route, once it is built. */
  whole: () => boolean,
): Adapter => ({
  name: 'fyrqo/adapters/duoryn',
  serverTarget: 'bun',
  build: (ctx) =>
    bunEntry(ctx, 'index.js', {
      from: Bun.resolveSync('#serve/duoryn', import.meta.dir),
      serve: 'serveDuoryn',
      more: `import.meta.dir + '/server/${DUORYN_PROGRAM}', ${JSON.stringify(besideOf(i18n))}, ${whole()}`,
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

/** Writes which files of the build in `outDir` the program sends, for the Rust server that starts it. */
export async function writeFileTable({
  outDir,
  i18n,
}: Pick<ResolvedConfig, 'outDir' | 'i18n'>): Promise<void> {
  const files = builtOptions(outDir).static
  const server = join(outDir, 'server')
  const table = files
    ? await fileTable(
        { ...files, dir: join(outDir, 'client'), endpoints: builtEndpoints(server) },
        besideOf(i18n),
      )
    : ''
  writeFileSync(join(server, `${DUORYN_FRONT}.${DUORYN_FILE_TABLE}`), table)
}

/** What the dev server gives to its bundle, and a built one has in itself. */
type DevParts = Pick<BuiltRoutes, 'manifest' | 'options' | 'serveOptions'>

/** The images of the app: what an import of one gives is what it gave to the JavaScript. */
const imagesOf = (config: ResolvedConfig, options: ImageOptions | undefined): Images | undefined =>
  options && {
    options,
    source: (file) =>
      IMAGE_FILE.test(file)
        ? describeImage(file, readFileSync(file), config.images).source
        : undefined,
  }

/** The server bundle of a build for development, with what it starts with. */
export interface DevBundle extends Pick<BuiltRoutes, 'manifest' | 'options'> {
  readonly serverEntry: string
}

/** What the program of the app is made of, from its server bundle `serverEntry`. */
async function duorynParts(config: ResolvedConfig, serverEntry: string, given: DevParts = {}) {
  const dir = dirname(serverEntry)
  const rust = config.backend.runtime === 'rust'
  const now = `?duoryn=${Date.now()}`
  /** The same layouts and pages stand in both lists. */
  const own: Pick<BuiltRoutes, 'serverHooks' | 'fallbacks' | 'routes'> = await import(
    join(dir, 'app.js') + now
  )
  const { serverHooks } = own
  const built: BuiltRoutes = await import(serverEntry + now)
  const app = { ...built, ...given, serverHooks }
  const { around, may, stays, files, ...more } = duoRoutes(config, app)
  const { limits } = config.server
  const most = config.duoryn?.workers
  const workers = most && Math.min(most, DUORYN_MOST_WORKERS)
  const waiting = config.duoryn?.waiting
  const paged = app.routes.some(({ page }) => page)
  const errors = files
    ? errorPagesOf(config, { ...app, ...own }, more.packs !== undefined)
    : undefined
  stays.push(...(errors?.stays ?? []))
  const parts = {
    patterns: app.routes.map(({ pattern }) => pattern),
    routes: errors ? [...may, ...errors.routes] : may,
    errors,
    operations: operationSchemas(app.routes, config.api.validateResponses),
    files,
    bodyLimit: Math.min(limits?.bodyBytes ?? BODY_LIMIT, DUORYN_BODY_LIMIT),
    timeout: limits?.requestTimeout ?? REQUEST_TIMEOUT,
    calls: config.server.fetch,
    lang: config.app?.lang ?? LANG,
    speech: speechOf(config, app.options?.i18n, app.manifest),
    i18n: app.options?.i18n,
    slashes: app.options?.trailingSlash ?? TRAILING_SLASH,
    images: imagesOf(config, app.options?.images),
    preferences: app.options?.preferences?.declared?.length ? app.options.preferences : undefined,
    env: {
      ...publicEnv(config.env, process.env),
      dev: given.options !== undefined,
      form: config.service?.form?.name,
    },
    ...more,
    paged,
    gives: !rust,
    ahead: paged && pagesAhead(app.options ?? {}),
    workers,
    waiting: waiting && Math.min(waiting, DUORYN_WAITING_MOST),
    behind: rust
      ? { name: 'the Rust server', start: `server/${config.rust.binary}`, lanes: false }
      : { name: "the app's JavaScript", start: 'bun index.js', lanes: true },
  }
  // The program sends these as files.
  const ahead = app.routes.flatMap(({ page, pattern }) => (page?.prerender ? [pattern] : []))
  return { parts, around, stays, files, made: more.made, prerendered: ahead }
}

/** What of the app would stay JavaScript beside a server in Duoryn, one line for each. */
export async function staysInDuoryn(
  config: ResolvedConfig,
  { serverEntry, options, ...given }: DevBundle,
): Promise<string[]> {
  const { parts, around, stays, prerendered } = await duorynParts(config, serverEntry, {
    ...given,
    // A server that is built keeps copies (`revalidate`), and development keeps none.
    options: { ...options, dev: false },
    serveOptions: config.server,
  })
  const { checkDuoServer } = await import('./duo-server.ts')
  return staying(around, stays, prerendered, await checkDuoServer(config, parts, () => {}))
}

/** One line for each part of the app that stays JavaScript. */
function staying(
  around: readonly string[],
  stays: readonly Stay[],
  prerendered: readonly string[],
  says: Pick<DuoServer, 'around' | 'stays' | 'losses'>,
): string[] {
  const all = [...around, ...(says.around ? [says.around] : [])]
  if (all.length) return all.map((why) => `every route: ${why}`)
  const routes = withoutMade([...stays, ...says.stays], prerendered)
  return [...routes.map(({ pattern, why }) => `${pattern}: ${why}`), ...says.losses]
}

/** Stops a build whose app lets no JavaScript run beside its program (`backend.javascript: 'refuse'`) when some would. */
function refuseBeside({ backend }: ResolvedConfig, would: readonly string[]): void {
  if (backend.javascript !== 'refuse' || !would.length) return
  throw new Error(
    [
      "[fyrqo] `backend.javascript: 'refuse'` keeps all JavaScript out of what the server in Duoryn answers. These need it:",
      ...would.map((line) => `  ${line}`),
    ].join('\n'),
  )
}

/** The program of the app for `fyrqo dev`, whose JavaScript is in the process of the dev server, and what stays in that. */
export async function devProgram(
  config: ResolvedConfig,
  { serverEntry, ...given }: DevBundle,
): Promise<{ file: string; stays: string[] }> {
  await checkDuorynServer(config)
  const { parts, around, stays, prerendered } = await duorynParts(config, serverEntry, {
    ...given,
    serveOptions: config.server,
  })
  const { buildDuoServer } = await import('./duo-server.ts')
  const server = await buildDuoServer(config, parts, () => {}, thisSystem())
  return { file: server.file, stays: staying(around, stays, prerendered, server) }
}

/**
 * Compiles the program of the app whose server bundle is `serverEntry` and whose pages at `prerendered` are files, and
 * says what it answers. The config's runtime is that of the server behind it. `change`: what makes the app's JavaScript say
 * the constants that only it can work out. `whole`: no route is left to it.
 */
export async function buildDuoryn(
  config: ResolvedConfig,
  serverEntry: string,
  prerendered: readonly string[],
  log: (m: string) => void,
): Promise<{ change: ReturnType<typeof sayingGiven> | undefined; whole: boolean }> {
  const started = performance.now()
  const dir = dirname(serverEntry)
  const rust = config.backend.runtime === 'rust'
  const rest = rust ? 'The Rust server' : 'JavaScript'
  const { parts, around, stays, files, made } = await duorynParts(config, serverEntry)
  // It loads the type checker, which no other build has.
  const { buildDuoServer } = await import('./duo-server.ts')
  const server = await buildDuoServer(config, parts, log, placeOf(config).system)
  const sends = files && made
  // An endpoint's file has a type of its own, which the program knows by the ending alone.
  const answers = Object.keys(builtEndpoints(dir)).filter((name) => extname(name))
  const { i18n } = parts
  const pages = i18n ? prerendered.map((page) => pageAt(i18n, page).path) : prerendered
  const sent = sends ? [...pages, ...answers] : []
  // The Rust server beside it has refused what it can't have.
  if (!rust) refuseBeside(config, staying(around, stays, sent, server))
  const to = join(dir, rust ? DUORYN_FRONT : DUORYN_PROGRAM)
  copyFileSync(server.file, to)
  const size = (statSync(to).size / 1024).toFixed(0)
  const ms = Math.round(performance.now() - started)
  log(`server in Duoryn → ${relative(config.root, to)} (${size} KB, ${ms} ms)`)
  const itself = files ? ', and sends the files of the app' : ''
  log(`Duoryn answers ${server.answers.join(', ') || 'no route itself'}${itself}`)
  const all = [...around, ...(server.around ? [server.around] : [])]
  // It makes the copies that the program gives out.
  let whole = !all.length && !server.losses.length && !parts.routes.some(({ kept }) => kept)
  if (all.length)
    log(
      `${rest} answers all routes, as this holds for every request: ${all.join(', ')}. The server in Duoryn only passes them on, so \`--runtime ${rust ? 'rust' : 'ts'}\` answers them faster`,
    )
  else {
    const own = [...withoutMade(stays, sent), ...server.stays]
    // A page of errors alone needs no more of it than those that Fyrqo leaves to it.
    whole &&= own.every(({ pattern }) => !isRoute(pattern))
    if (own.length) log([`${rest} answers`, ...listed(own)].join('\n'))
    if (server.losses.length)
      log(
        [
          `Duoryn answers these too, up to what it has no form for. ${rest} answers a request that gets there`,
          ...server.losses.map((place) => `  ${place}`),
        ].join('\n'),
      )
  }
  return { change: server.given.length ? sayingGiven(server.given) : undefined, whole }
}
