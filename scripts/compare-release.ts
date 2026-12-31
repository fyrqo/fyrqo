/**
 * What an app notices when it updates from the last release to this tree. Every example and every starter of the last
 * release is built twice, with the last release from npm and with this tree's package. Both get the same requests
 * (`scripts/compare-answers.ts`). A difference is no mistake by itself, but somebody has to tell it: each needs a
 * `Changes (<area>):` paragraph in a changeset (`scripts/release-changes.ts`). One that nobody told fails, with both sides.
 *
 *   bun scripts/compare-release.ts [app…]              the TypeScript server on Bun; `examples/basic`: only that app
 *   bun scripts/compare-release.ts --host rust [app…]  the same apps on another host: node, deno, rust or cloudflare
 *   bun scripts/compare-release.ts --upgrading         what the "Upgrading" page will say of the next release
 *   bun scripts/compare-release.ts --last              what the last release's side is called: a name for a cache
 *
 * The apps are those of the last release because that is what people have: the examples of its tag, and what its
 * `create-fyrqo` writes. The two sides differ in the version of `fyrqo` and in nothing else: this tree's side starts
 * from the other one's lockfile. The last release's side is kept, built, in ~/.cache/fyrqo/last-release.
 */
import {
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join, relative } from 'node:path'
import { ENV_HOST, ENV_WORKERS, HEALTH_PATH } from '../packages/fyrqo/src/config/defaults.ts'
import { record } from '../packages/fyrqo/src/config/guards.ts'
import { compareAnswers, type Version } from './compare-answers.ts'
import { TEMPLATES } from './export-templates.ts'
import { startLocal } from './local-server.ts'
import { tarballName } from './publish.ts'
import { npmIntegrity } from './registries.ts'
import {
  type Change,
  changesSince,
  type Difference,
  describe,
  groups,
  HOW_TO_TELL,
  names,
  tellers,
  upgrading,
  versionsIn,
} from './release-changes.ts'

const ROOT = join(import.meta.dir, '..')
const KEPT = join(homedir(), '.cache', 'fyrqo', 'last-release')
/** A kept side nobody used for this long goes. */
const KEEP = 7 * 86_400_000
/** How often an app is asked while there is a difference that nobody told. */
const LOOKS = 3
/** What a side is called until all of it is there. */
const MAKING = 'making-'
// Each file by its whole path: the preflight runs this check again when one that it names has changed.
const PACKAGE = join(ROOT, 'packages', 'fyrqo', 'package.json')
const CHANGELOGS = {
  fyrqo: join(ROOT, 'packages', 'fyrqo', 'CHANGELOG.md'),
  'create-fyrqo': join(ROOT, 'packages', 'create-fyrqo', 'CHANGELOG.md'),
}
const CONFIG = 'fyrqo.config.ts'
const RESULTS = 'results.json'

const ENV = {
  ...process.env,
  // Both versions seal sessions with this key, so a visitor of one is a visitor of the other.
  SESSION_SECRET: 'compare-release-key-0123456789abcdef',
  [ENV_HOST]: '127.0.0.1',
  [ENV_WORKERS]: '1',
  NO_COLOR: '1',
}

/** Prints the `Cookie` header of somebody who signed in, by every name the apps look for. */
const SIGN_IN = `import { testClient } from 'fyrqo/test'
const visitor = { user: 'ada', userId: 'ada', role: 'admin' }
await testClient((r) => (console.log(r.headers.get('cookie')), new Response())).as(visitor).fetch('/')`

interface Host {
  runtime: 'ts' | 'rust'
  /** What its adapter writes in the output folder: the server's folder, and in it the files for browsers. */
  dir: string
  files: string
  /** The command that serves what is in that folder. */
  serve: (dir: string, side: string) => string[]
  /** The npm packages whose commands it needs. */
  needs?: Record<string, string>
}

const HOSTS: Record<string, Host> = {
  bun: {
    runtime: 'ts',
    dir: '',
    files: 'client',
    serve: (dir) => ['bun', join(dir, 'index.js')],
  },
  node: {
    runtime: 'ts',
    dir: 'node',
    files: 'client',
    serve: (dir) => ['node', join(dir, 'index.js')],
  },
  deno: {
    runtime: 'ts',
    dir: 'deno',
    files: 'client',
    // Not its command: that only starts this program, and would leave it running.
    serve: (dir, side) => [
      join(side, 'node_modules', 'deno', 'deno'),
      ...['run', '-A', '--unstable-net', join(dir, 'server.js')],
    ],
    needs: { deno: '^2.0.0' },
  },
  cloudflare: {
    runtime: 'ts',
    dir: 'cloudflare',
    files: 'assets',
    serve: (dir, side) => [
      join(side, 'node_modules', '.bin', 'wrangler'),
      ...['dev', '-c', join(dir, 'wrangler.json')],
      ...['--var', `SESSION_SECRET:${ENV.SESSION_SECRET}`],
    ],
    needs: { wrangler: '^4.0.0' },
  },
  rust: {
    runtime: 'rust',
    dir: '',
    files: 'client',
    serve: (dir) => [join(dir, 'server', 'app')],
  },
}

function hostOf(name: string): Host {
  const host = HOSTS[name]
  if (!host) throw new Error(`Expected a host: ${Object.keys(HOSTS).join(', ')}`)
  return host
}

/** How a command ended, with what it said about a failure. */
interface Ran {
  ok: boolean
  output: string
}

/** What the author of an app ran, by command, and whether the last of it, the build for the host, worked. */
interface Results {
  ran: Record<string, Ran>
  built: boolean
}

/** One version of every app, in a folder of its own. */
export interface Side {
  dir: string
  results: Record<string, Results>
}

/** What Fyrqo said when it refused to build an app: its host does not have what the app needs. */
function refusal({ built, ran }: Results): string | undefined {
  const { output = '' } = Object.values(ran).at(-1) ?? {}
  return !built && output.startsWith('error [fyrqo]') ? output : undefined
}

function run(cwd: string, ...cmd: string[]): Ran {
  const r = Bun.spawnSync(cmd, { cwd, env: ENV, stdout: 'pipe', stderr: 'pipe' })
  const [out, errors] = [r.stdout, r.stderr].map((text) => Bun.stripANSI(String(text)).trim())
  const ok = r.exitCode === 0
  return { ok, output: (ok ? out : errors || out) ?? '' }
}

/** Runs what has to work; its output, or an error with it. */
function need(cwd: string, ...cmd: string[]): string {
  const { ok, output } = run(cwd, ...cmd)
  if (!ok) throw new Error(`${cmd.join(' ')} failed in ${cwd}\n${output}`)
  return output
}

const readJson = (file: string): Record<string, unknown> =>
  record(JSON.parse(readFileSync(file, 'utf8'))) ?? {}

/** The apps of a side, every folder with a config below `examples` and `starters`, or those of `only`. */
function appsOf(dir: string, only: string[]): string[] {
  const apps = [...new Bun.Glob(`{examples,starters}/**/${CONFIG}`).scanSync(dir)]
    .filter((file) => !file.includes('node_modules'))
    .map(dirname)
    .sort()
  const unknown = only.filter((name) => !apps.includes(name))
  if (unknown.length || !apps.length)
    throw new Error(`No app ${unknown.join(', ')}. There are: ${apps.join(', ')}`)
  return only.length ? only : apps
}

// ---------------------------------------------------------------------------------------------------------------
// The two sides: one Bun workspace each.

/** What `side` installs: the apps, and `fyrqo` from npm (a version) or from a file. */
function manifest(side: string, fyrqo: string, more: Record<string, string> = {}): void {
  const workspaces = ['examples/*', 'starters/*', 'starters/*/apps/*', 'starters/*/packages/*']
  const { devDependencies = {} } = readJson(join(ROOT, 'package.json'))
  const { typescript, '@types/bun': bun } = record(devDependencies) ?? {}
  const dependencies = { fyrqo, typescript, '@types/bun': bun, ...more }
  const all = { private: true, type: 'module', workspaces, dependencies, overrides: { fyrqo } }
  writeFileSync(join(side, 'package.json'), JSON.stringify(all, null, 2))
}

/** Installs what `side` needs. Of its tools, some download or unpack their program when they first run. */
function install(side: string, tools: Record<string, string> = {}): void {
  need(side, 'bun', 'install', '--ignore-scripts')
  for (const tool of Object.keys(tools))
    need(side, join(side, 'node_modules', '.bin', tool), '--version')
}

/** The apps of the last release in `side`: the examples as its tag has them, the starters as its CLI writes them. */
function lastApps(
  side: string,
  version: string,
  create: string,
  tools: Record<string, string> = {},
): void {
  const tag = `fyrqo@${version}`
  if (!run(ROOT, 'git', 'rev-parse', '--verify', `${tag}^{commit}`).ok)
    throw new Error(`This checkout does not have the tag ${tag}: run \`git fetch --tags\``)
  const files = ['examples', 'tsconfig.json', 'tsconfig.base.json']
  need(ROOT, 'git', 'archive', '--output', join(side, 'examples.tar'), tag, ...files)
  need(side, 'tar', 'xf', 'examples.tar')
  for (const file of new Bun.Glob('examples/*/package.json').scanSync(side)) {
    const text = readFileSync(join(side, file), 'utf8')
    writeFileSync(join(side, file), text.replaceAll('"workspace:*"', '"*"'))
  }
  manifest(side, version, { 'create-fyrqo': create, ...tools })
  install(side)
  const cli = join(side, 'node_modules', 'create-fyrqo', 'src')
  // One more starter has everything a starter can be asked for. The last release says what that is.
  const extras = /EXTRAS = \[([^\]]*)\]/.exec(readFileSync(join(cli, 'versions.ts'), 'utf8'))?.[1]
  const all = [...(extras ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1]).join(',')
  if (!all) throw new Error(`create-fyrqo ${create} does not say what its --with takes`)
  const starters: Record<string, string>[] = [
    ...TEMPLATES.map(({ dir, title, ...options }) => ({ dir, ...flagsOf(options) })),
    { dir: 'everything', with: all },
  ]
  for (const { dir = '', ...options } of starters) {
    const flags = Object.entries(options).flatMap(([name, value]) => [`--${name}`, value])
    const quiet = ['--yes', '--no-install', '--no-git']
    need(side, 'bun', join(cli, 'index.ts'), join('starters', dir), ...quiet, ...flags)
  }
  install(side, tools)
}

/** The options of a starter that are plain words, as flags of `bun create fyrqo`. */
const flagsOf = (options: object): Record<string, string> =>
  Object.fromEntries(
    Object.entries(options).filter((o): o is [string, string] => typeof o[1] === 'string'),
  )

/** The versions of the last release, and its side's folder. Another version of this script may make another side. */
async function lastRelease(host: string) {
  const version = await lastVersion('fyrqo')
  const create = await lastVersion('create-fyrqo')
  const recipe = Bun.hash(readFileSync(import.meta.path)).toString(36)
  return { version, create, dir: join(KEPT, `${host}-${version}-${create}-${recipe}`) }
}

type Release = Awaited<ReturnType<typeof lastRelease>>

/** The last release's side with its apps built: made on the first run for a version, and kept. */
function lastSide({ version, create, dir }: Release, host: string, only: string[]): Side {
  if (!existsSync(dir)) {
    mkdirSync(KEPT, { recursive: true })
    const making = mkdtempSync(join(KEPT, MAKING))
    console.log(`Building the apps of fyrqo ${version} with it (once)`)
    lastApps(making, version, create, hostOf(host).needs)
    const apps = appsOf(making, only)
    const results = Object.fromEntries(apps.map((app) => [app, author(making, app, host)]))
    // One that failed, or some of them, are for this run only. Of two runs at once, the first to finish is kept.
    const all = !only.length && Object.values(results).every((r) => r.built || refusal(r))
    if (!all || existsSync(dir)) return { dir: making, results }
    writeFileSync(join(making, RESULTS), JSON.stringify(results))
    renameSync(making, dir)
  }
  const now = new Date()
  utimesSync(dir, now, now)
  for (const other of readdirSync(KEPT)) {
    const old = join(KEPT, other)
    if (now.getTime() - statSync(old).mtimeMs > KEEP) rmSync(old, { recursive: true, force: true })
  }
  const results = kept(readJson(join(dir, RESULTS)))
  const named = appsOf(dir, only)
  return {
    dir,
    results: Object.fromEntries(Object.entries(results).filter(([app]) => named.includes(app))),
  }
}

/** The results a side was kept with. */
const kept = (json: Record<string, unknown>): Side['results'] =>
  Object.fromEntries(
    Object.entries(json).map(([app, of]) => {
      const { built, ran } = record(of) ?? {}
      const commands = Object.entries(record(ran) ?? {}).map(([name, one]) => {
        const { ok, output } = record(one) ?? {}
        return [name, { ok: ok === true, output: String(output) }] as const
      })
      return [app, { built: built === true, ran: Object.fromEntries(commands) }]
    }),
  )

const OUTPUT = /\/(?:node_modules|dist|\.fyrqo|results\.json)(?:\/|$)/

/** Makes this tree's `side`: the apps of the `last` one, after what an update of `fyrqo` changes in them. */
function thisSide(side: string, last: string, tools: Record<string, string> = {}): void {
  need(ROOT, 'bun', 'scripts/build-types.ts')
  const version = String(readJson(PACKAGE).version)
  need(dirname(PACKAGE), 'bun', 'pm', 'pack', '--destination', side, '--quiet')
  cpSync(last, side, {
    recursive: true,
    filter: (file) => !OUTPUT.test(file.slice(last.length)),
  })
  // From where it lies in every side: Bun names the browser's files also after the folder of the package, and a side has
  // another name each time, which moved the sizes by some bytes.
  manifest(side, `file:./${tarballName('fyrqo', version)}`, tools)
  // The crates are not out yet either. An app with a crate of its own sets their version, as `fyrqo doctor` says.
  const crates = readdirSync(join(ROOT, 'crates')).map(
    (name) => `${name} = { path = ${JSON.stringify(join(ROOT, 'crates', name))} }`,
  )
  mkdirSync(join(side, '.cargo'))
  writeFileSync(join(side, '.cargo/config.toml'), `[patch.crates-io]\n${crates.join('\n')}\n`)
  for (const file of new Bun.Glob('{examples,starters}/**/Cargo.toml').scanSync(side)) {
    const toml = readFileSync(join(side, file), 'utf8')
    writeFileSync(
      join(side, file),
      toml.replace(/^(fyrqo[a-z-]* = (?:\{ version = )?)"[^"]*"/gm, `$1"${version}"`),
    )
  }
  install(side, tools)
}

// ---------------------------------------------------------------------------------------------------------------
// One app: what its author runs, then what its visitors get.

/** The command of the `fyrqo` an app has installed. */
function cli(side: string, app: string): string[] {
  const bin = join('node_modules', 'fyrqo', 'bin', 'fyrqo.ts')
  const own = join(side, app, bin)
  return ['bun', existsSync(own) ? own : join(side, bin)]
}

/** An app's config with the adapter of `host`, as its author would write it. */
function movedTo(host: string, config: string): string {
  const { runtime } = hostOf(host)
  const from = `from 'fyrqo/adapters/${host}'`
  if (
    /fyrqo\/adapters\/static/.test(config) ||
    (host === 'bun' && !/fyrqo\/adapters\//.test(config))
  )
    return config
  const moved = /fyrqo\/adapters\//.test(config)
    ? config.replace(/\{ (\w+) \} from 'fyrqo\/adapters\/[\w-]+'/, (all, name) =>
        name === `${host}Adapter` ? all : `{ ${host}Adapter as ${name} } ${from}`,
      )
    : `import { ${host}Adapter } ${from}\n${config}`.replace(
        'defineConfig({',
        `defineConfig({\n  adapter: ${host}Adapter(),`,
      )
  return moved.replace(/runtime: '\w+'/g, `runtime: '${runtime}'`)
}

/** Whether an app is written for `host`: it builds and starts there. Another host may not have what it needs. */
function writtenFor(host: string, side: string, app: string): boolean {
  const config = readFileSync(join(side, app, CONFIG), 'utf8')
  return movedTo(host, config) === config
}

/** Runs what the author of an app runs after an update, then builds it for `host`. */
export function author(side: string, app: string, host: string): Results {
  const dir = join(side, app)
  const fyrqo = cli(side, app)
  const file = join(dir, CONFIG)
  const own = readFileSync(file, 'utf8')
  const moved = movedTo(host, own)
  const { scripts } = readJson(join(dir, 'package.json'))
  const tsc = join(side, 'node_modules', '.bin', 'tsc')
  // Two runs never have the folder and the time a test took in common.
  const runs = (...cmd: string[]): Ran => {
    const { ok, output } = run(dir, ...cmd)
    return { ok, output: output.replaceAll(`${side}/`, '').replace(/ \[[\d.]+m?s\]/g, '') }
  }
  const ran: Record<string, Ran> = { 'fyrqo sync': runs(...fyrqo, 'sync') }
  if (existsSync(tsc)) ran['tsc --noEmit'] = runs(tsc, '--noEmit')
  if (record(scripts)?.test) ran['bun test'] = runs('bun', 'test')
  // An app of another host is asked on this one, and also builds as it is. What Rust compiles waits for its own host.
  if (moved !== own && !own.includes("runtime: 'rust'"))
    ran['fyrqo build'] = runs(...fyrqo, 'build')
  try {
    writeFileSync(file, moved)
    const built = (): Ran => runs(...fyrqo, 'build', '--runtime', hostOf(host).runtime)
    const build = built()
    ran[moved === own ? 'fyrqo build' : `fyrqo build for ${host}`] = build
    if (build.ok || !build.output.includes('Size budget exceeded')) return { ran, built: build.ok }
    // Whoever has an app that outgrows its budget raises that and goes on.
    writeFileSync(file, moved.replace(/\b(clientJs|css): [\d.]+/g, '$1: 1e6'))
    return { ran, built: built().ok }
  } finally {
    writeFileSync(file, own)
  }
}

/** `line` without the size that is over a budget: the same budget failed before, and the comparison shows what grew. */
const withoutSize = (line: string): string => line.replace(/[\d.]+ \w+(?= > budget )/, '')

/** What an app's author sees after the update and did not see before. */
function seen(app: string, before: Results, after: Results): Difference[] {
  return Object.entries(before.ran).flatMap(([request, old]) => {
    const now = after.ran[request]
    if (!now || now.ok) return []
    const known = new Set(old.ok ? [] : old.output.split('\n').map(withoutSize))
    // What says more about a line stands further in below it, and is no news either where that one is none.
    let isKnown = false
    const lines = now.output.split('\n').filter((line) => {
      if (!isKnown || !/^ {4}\S/.test(line)) isKnown = known.has(withoutSize(line))
      return !isKnown
    })
    const text = lines.join('\n')
    const was = old.ok ? 'works' : old.output
    return text ? [{ app, request, address: '', part: 'result', old: was, new: text }] : []
  })
}

/** The builds in an app's output folder: one per service, or the app itself (''). */
function buildsOf(dir: string): string[] {
  const services = [...new Bun.Glob('*/service.json').scanSync(join(dir, 'dist'))].map(dirname)
  return services.length ? services.sort() : ['']
}

/** One build of an app that answers, or what its server said when it did not start. */
type Started = { proc: Bun.Subprocess; version: Version } | { said: string }

/** Fyrqo's reason in what a server said when it did not start: alone, or behind the name of the runtime's error. */
export const reasonIn = (said: string): string | undefined =>
  /^.{0,60}?(\[fyrqo\] .*\bfailed\b.*)$/m.exec(said)?.[1]

/** What a server said. Node also prints the line that threw: in a bundle that is all of its code. */
const saidIn = (log: string): string =>
  Bun.stripANSI(readFileSync(log, 'utf8'))
    .split('\n')
    .filter((line) => line.length < 1000)
    .join('\n')
    .trim()

/** Starts one build of an app. */
async function start(side: string, app: string, service: string, host: Host): Promise<Started> {
  const dir = join(side, app)
  const out = join(dir, 'dist', service)
  const files = join(out, 'static')
  const server = join(out, host.dir)
  const isStatic = existsSync(files)
  const command = isStatic
    ? [...cli(side, app), 'preview', '--strict-port']
    : host.serve(server, side)
  const log = join(dir, 'dist', 'server.log')
  const spawn = (port: number): Bun.Subprocess => {
    const to = openSync(log, 'w')
    try {
      return Bun.spawn([...command, '--port', String(port)], {
        cwd: dir,
        env: { ...ENV, FYRQO_DIST: out },
        stdout: to,
        stderr: to,
      })
    } finally {
      closeSync(to)
    }
  }
  try {
    const { proc, port } = await startLocal(`${app} ${service}`.trim(), spawn, HEALTH_PATH)
    return { proc, version: { port, dir, files: isStatic ? files : join(server, host.files) } }
  } catch (error) {
    const said = existsSync(log) ? saidIn(log) : ''
    return { said: said.replaceAll(`${side}/`, '') || String(error) }
  }
}

/** Asks every build of an app, in both versions. `starts`: the one of the last release has to start. */
async function askApp(
  old: string,
  now: string,
  app: string,
  host: Host,
  starts: boolean,
): Promise<{ found: Difference[]; asked: number }> {
  const all: { found: Difference[]; asked: number } = { found: [], asked: 0 }
  const session = need(join(old, app), 'bun', '-e', SIGN_IN)
  for (const service of buildsOf(join(old, app))) {
    const list = need(join(old, app), ...cli(old, app), 'routes', ...(service ? [service] : []))
    const routes = [...list.matchAll(/^✓ (\/\S*)/gm)].map((m) => m[1] ?? '')
    if (!routes.length) throw new Error(`${app}: found no routes in\n${list}`)
    const name = service ? `${app} ${service}` : app
    const [a, b] = await Promise.all([
      start(old, app, service, host),
      start(now, app, service, host),
    ])
    try {
      if ('said' in a) {
        const why = starts ? undefined : reasonIn(a.said)
        if (!why) throw new Error(`${name} of the last release does not start:\n${a.said}`)
        console.log(`${name}: does not start on this host. ${why}`)
      } else if ('said' in b) {
        const place = { app: name, request: 'fyrqo preview', address: '', part: 'result' }
        all.found.push({ ...place, old: 'works', new: b.said })
      } else {
        const versions = { old: a.version, new: b.version }
        const { found, asked } = await compareAnswers({ name, routes, session, ...versions })
        all.found.push(...found)
        all.asked += asked
      }
    } finally {
      for (const one of [a, b])
        if ('proc' in one) {
          one.proc.kill()
          await one.proc.exited
        }
    }
  }
  return all
}

/** Builds each app of the last release with this tree too, and compares the two. `told`: a changeset names it. */
export async function compareSides(
  old: Side,
  dir: string,
  told: (d: Difference) => boolean,
  host = 'bun',
): Promise<Difference[]> {
  const on = hostOf(host)
  const found: Difference[] = []
  for (const [app, before] of Object.entries(old.results)) {
    const t0 = performance.now()
    const own = writtenFor(host, old.dir, app)
    if (!before.built) {
      const why = own ? undefined : refusal(before)
      if (!why) {
        const said = Object.values(before.ran).at(-1)?.output
        throw new Error(`${app} of the last release does not build:\n${said}`)
      }
      console.log(`${app}: not on ${host}. ${why}`)
      continue
    }
    const after = author(dir, app, host)
    const differs = seen(app, before, after)
    let asked = 0
    let looks = 1
    if (after.built) {
      const first = await askApp(old.dir, dir, app, on, own)
      asked = first.asked
      let lasts = first.found
      for (; looks < LOOKS && !lasts.every(told); looks++)
        lasts = lasting(lasts, (await askApp(old.dir, dir, app, on, own)).found, told)
      differs.push(...lasts)
    }
    found.push(...differs)
    const time = `${((performance.now() - t0) / 1000).toFixed(1)} s${looks > 1 ? `, ${looks} looks` : ''}`
    console.log(`${app}: ${asked} requests, ${count(groups(differs))} (${time})`)
  }
  return found
}

const count = ({ length }: unknown[]): string => `${length} difference${length === 1 ? '' : 's'}`

const placeOf = (d: Difference): string => JSON.stringify([d.app, d.request, d.address, d.part])

const numberless = (text: string): string => text.replace(/\d+/g, '0')

/**
 * What counts of two looks. Time or chance may make a difference, so one that nobody told has to be there `again`. And
 * a number has to be the last release's each time: one that changes there too counts visits or time.
 */
export function lasting(
  first: Difference[],
  again: Difference[],
  told: (d: Difference) => boolean,
): Difference[] {
  // What the last release said the second time, by place.
  const said = new Map<string, Set<string>>()
  for (const d of again)
    if (!told(d)) said.set(placeOf(d), (said.get(placeOf(d)) ?? new Set<string>()).add(d.old))
  return first.filter((d) => {
    const there = said.get(placeOf(d))
    const counts = numberless(d.old) === numberless(d.new) && !there?.has(d.old)
    return told(d) || (there !== undefined && !counts)
  })
}

/** The differences and the changes that tell them. `ok` when each is told. */
export function report(
  found: Difference[],
  changes: Change[],
  version: string,
): { ok: boolean; text: string } {
  const teller = tellers(found, changes)
  const lines = changes.flatMap((change) => {
    const told = groups(found.filter((d) => teller.get(d) === change))
    return told.length ? [`✓ ${change.what}`, ...told.map(({ all }) => `    ${where(all)}`)] : []
  })
  const silent = groups(found.filter((d) => !teller.get(d)))
  if (!silent.length)
    return { ok: true, text: [...lines, 'A changeset tells every difference.'].join('\n') }
  const title = `${count(silent)} that no changeset tells`
  const untold = silent.map((group) => `✗ ${describe(group, version)}`)
  return { ok: false, text: [...lines, '', title, '', ...untold, '', HOW_TO_TELL].join('\n') }
}

/** What differs and where, in one line. */
function where(all: Difference[]): string {
  const places = [...new Set(all.map((d) => `${d.app} ${d.address}`.trim()))]
  const more = places.length > 1 ? ` and ${places.length - 1} more` : ''
  return `${all[0]?.part}: ${places[0]}${more}`
}

/** The newest version in a package's changelog that is on npm: the last release this tree comes after. */
async function lastVersion(name: keyof typeof CHANGELOGS): Promise<string> {
  for (const { version } of versionsIn(readFileSync(CHANGELOGS[name], 'utf8')))
    if (await npmIntegrity(name, version)) return version
  throw new Error(`npm has no version of ${name} that its changelog names`)
}

/** Compares this tree with the last release. True when a changeset tells every difference. */
async function compare(host: string, only: string[]): Promise<boolean> {
  const { needs } = hostOf(host)
  const release = await lastRelease(host)
  const { version } = release
  const changes = changesSince(version)
  const old = lastSide(release, host, only)
  const now = mkdtempSync(join(tmpdir(), 'fyrqo-compare-'))
  try {
    thisSide(now, old.dir, needs)
    console.log(`fyrqo ${version} from npm and this tree, on ${host}`)
    const told = (d: Difference): boolean => changes.some((change) => names(change, d))
    const found = await compareSides(old, now, told, host)
    const { ok, text } = report(found, changes, version)
    console.log(text)
    return ok
  } finally {
    rmSync(now, { recursive: true, force: true })
    if (basename(old.dir).startsWith(MAKING)) rmSync(old.dir, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const option = (name: string): string | undefined => {
    const at = args.indexOf(name)
    return at < 0 ? undefined : (args.splice(at, 2)[1] ?? '')
  }
  const host = option('--host') ?? 'bun'
  if (args.includes('--upgrading')) {
    const version = await lastVersion('fyrqo')
    console.log(`# After ${version}\n\n${upgrading(changesSince(version))}`)
  } else if (args.includes('--last')) {
    console.log(basename((await lastRelease(host)).dir))
  } else if (
    !(await compare(
      host,
      args.map((app) => relative('.', app)),
    ))
  )
    process.exitCode = 1
}
