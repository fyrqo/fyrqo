/**
 * Duoryn's compiler: where it is, and what it makes of a `.duo` file for JavaScript (a WebAssembly module, the code that
 * calls it, and its types). An output is kept in the work folder until a file it is made of changes.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { codeFrame } from '#compiler/rust'
import { DUORYN_ARM64_LEAST, DUORYN_SERVER_LEAST, ENV_DUORYN } from '#config/defaults-duoryn'
import { isRecord } from '#config/guards'
import { display } from './boundary.ts'
import type { ResolvedConfig } from './config.ts'
import type { System } from './languages/systems.ts'

export type DuoConfig = Pick<ResolvedConfig, 'root' | 'srcDir' | 'workDir' | 'duoryn'>

const cacheOf = ({ workDir }: DuoConfig): string => join(workDir, 'cache', 'duo')

/** A function of a `.duo` file, as a program that calls it has to know it. */
export interface DuoNeeds {
  name: string
  parameters: string[]
  /** The Duoryn types of the parameters, and of what it gives, which is '' for nothing. */
  takes: string[]
  result: string
  /** `none`: it gives nothing. `result`: it can give back an error. */
  gives: 'none' | 'value' | 'result'
  /** The permissions that it has, such as `files`: its own and those of all that it calls. */
  needs: string[]
}

/** A field of a record, by its name in Duoryn and in JSON. */
export interface DuoField {
  name: string
  json: string
  type: string
  /** It may be missing in JSON: it has a default, or it is an `Option`. */
  optional: boolean
}

/** A record or an enum that the functions of a `.duo` file take or give. */
export interface DuoShape {
  name: string
  /** Of a record. */
  fields?: DuoField[]
  /** Of an enum whose variants hold nothing: their names in Duoryn and in JSON. */
  names?: { name: string; json: string }[]
}

/** What the compiler made of one `.duo` file. */
export interface DuoOutput {
  /** The file's path from `srcDir`, without `.duo`: `lib/prices`. */
  name: string
  /** The code that calls the module: `export default load(module)`. */
  js: string
  /** The WebAssembly module, a file in the work folder. */
  wasm: string
  types: string
  /** What the functions of the file are, and what they need. */
  functions: DuoNeeds[]
  /** The records and enums that are declared in the file itself. */
  shapes: DuoShape[]
  /** All files it is made of: the `.duo` files, and the settings of packages. Absolute. */
  sources: string[]
}

/** A part of the cache's key: another number makes everything anew. */
const FORMAT = 2

/** A `.duo` file that can't be compiled. */
export class DuoError extends Error {
  override name = 'DuoError'
  constructor(
    message: string,
    /** The compiler's code for the mistake, such as `E206`. */
    readonly code?: string,
  ) {
    super(message)
  }
}

/** There is no compiler to run. */
export class NoDuoryn extends Error {
  override name = 'NoDuoryn'
}

const HOW =
  "Get the portable edition, one `.mjs` file, from https://www.duoryn.com/get-started, and name it in fyrqo.config.ts, `duoryn: { compiler: 'tools/duoryn.mjs' }`"

const isFile = (path: string): boolean =>
  statSync(path, { throwIfNoEntry: false })?.isFile() ?? false

/** The compiler's file: `duoryn.compiler`, then `FYRQO_DUORYN`, then `duoryn` on the PATH. */
function compilerFile({ root, duoryn }: DuoConfig): string {
  const named = [
    ['`duoryn.compiler`', duoryn?.compiler],
    [ENV_DUORYN, process.env[ENV_DUORYN]],
  ] as const
  for (const [by, path] of named) {
    if (!path) continue
    const file = resolve(root, path)
    if (!isFile(file))
      throw new NoDuoryn(`There is no Duoryn compiler at ${path}, which ${by} names.`)
    return file
  }
  const found = Bun.which('duoryn')
  if (found) return found
  throw new NoDuoryn(
    `\`.duo\` files need the Duoryn compiler, and there is none. ${HOW} or in ${ENV_DUORYN}.`,
  )
}

/** The portable edition is JavaScript: this Bun runs it. */
const isPortable = (file: string): boolean => /\.[cm]?js$/.test(file)

/** Runs the compiler in the app's folder. */
async function run(
  file: string,
  args: string[],
  root: string,
): Promise<{ ok: boolean; said: string; out: string }> {
  const command = isPortable(file) ? [process.execPath, file] : [file]
  try {
    const child = Bun.spawn([...command, ...args], {
      cwd: root,
      env: process.env,
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const [out, err, status] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ])
    return { ok: status === 0, said: `${err}\n${out}`.trim(), out }
  } catch (error) {
    throw new NoDuoryn(
      `The Duoryn compiler ${file} could not start: ${error instanceof Error ? error.message : error}`,
    )
  }
}

/** The version of each compiler this process asked, by its file as it was then. */
const versions = new Map<string, Promise<string>>()

function versionOf(file: string, root: string): Promise<string> {
  const { mtimeMs, size } = statSync(file)
  const key = `${file}:${mtimeMs}:${size}`
  const known = versions.get(key)
  if (known) return known
  const asked = run(file, ['--version'], root).then(({ ok, said }) => {
    if (ok) return said
    versions.delete(key)
    throw new NoDuoryn(`${file} is no Duoryn compiler that runs here: ${said}`)
  })
  versions.set(key, asked)
  return asked
}

/** Why a Duoryn of this version makes no server, or `undefined`. `said`: what `--version` prints. */
export const oldForServer = (said: string): string | undefined =>
  olderThan(
    said,
    DUORYN_SERVER_LEAST,
    'A server in Duoryn',
    'in an older one a few long calculations stop all other answers',
  )

function olderThan(said: string, least: string, what: string, why: string): string | undefined {
  const version = /\d+\.\d+\.\d+/.exec(said)?.[0]
  if (!version || Bun.semver.order(version, least) >= 0) return undefined
  return `[fyrqo] ${what} needs Duoryn ${least} or newer, and this is ${version}: ${why}. ${HOW} or in ${ENV_DUORYN}.`
}

/** How the compiler is told the processor of the server. Without a word it is x86-64, on every machine. */
async function targetOf(
  compiler: string,
  root: string,
  system: System | undefined,
): Promise<string[]> {
  if (!system?.startsWith('linux-arm64')) return []
  const old = olderThan(
    await versionOf(compiler, root),
    DUORYN_ARM64_LEAST,
    `A program for ${system}`,
    'an older one makes programs for x86-64 alone',
  )
  if (old) throw new NoDuoryn(old)
  return ['--target', 'arm64']
}

/** Fails when the compiler of this app is too old for a server. */
export async function checkServerCompiler(config: DuoConfig): Promise<void> {
  const old = oldForServer(await versionOf(compilerFile(config), config.root))
  if (old) throw new Error(old)
}

/** The packages that `duoryn.toml` in `dir` names, with their places. */
function packagesIn(dir: string): { file: string; places: Map<string, string> } | undefined {
  const file = join(dir, 'duoryn.toml')
  if (!isFile(file)) return undefined
  const places = new Map<string, string>()
  let toml: unknown
  try {
    toml = Bun.TOML.parse(readFileSync(file, 'utf8'))
  } catch {
    // The compiler says what is wrong with it.
  }
  const listed = isRecord(toml) && isRecord(toml.dependencies) ? toml.dependencies : {}
  for (const [name, of] of Object.entries(listed)) {
    const path = isRecord(of) ? of.path : of
    if (typeof path === 'string') places.set(name, resolve(dir, path))
  }
  return { file, places }
}

/**
 * The files that `entry` is made of, with their text. It is read without the compiler, whose portable edition does not
 * list them: a file more than it uses (a `use` in a comment) only makes the output anew once too often.
 */
export function duoSources(entry: string): Map<string, string> {
  const found = new Map<string, string>()
  const waiting = [entry]
  const add = (file: string): void => {
    if (!found.has(file)) found.set(file, readFileSync(file, 'utf8'))
  }
  const lock = join(dirname(entry), 'duoryn.lock')
  if (isFile(lock)) add(lock)
  for (const file of waiting) {
    if (found.has(file)) continue
    add(file)
    const dir = dirname(file)
    const settings = [packagesIn(dir), packagesIn(dirname(dir))].filter((s) => s !== undefined)
    for (const { file: toml } of settings) add(toml)
    for (const [, name = ''] of (found.get(file) ?? '').matchAll(/\buse\s+([\w./-]+)/g)) {
      const places = [join(dir, name), join(dirname(entry), name)]
      for (const { places: packages } of settings) {
        const at = packages.get(name)
        if (at) places.push(at, join(at, 'src/lib'))
      }
      for (const place of places)
        for (const path of [place, `${place}.duo`])
          if (path.endsWith('.duo') && isFile(path)) waiting.push(path)
    }
  }
  return found
}

/** `src/lib/prices.duo:4:7  E206  type mismatch: …`: how the compiler says it. */
const MISTAKE = /^(.+?):(\d+):(\d+)\s+(E\d+)\s+(.+)$/m

function mistake(root: string, entry: string, said: string): DuoError {
  const [, path, line, column, code, text = ''] = MISTAKE.exec(said) ?? []
  if (!path) return new DuoError(`${display(root, entry)}: Duoryn can't compile this file: ${said}`)
  const file = resolve(root, path)
  const [at, from] = [Number(line), Number(column)]
  const frame = isFile(file) ? `\n${codeFrame(readFileSync(file, 'utf8'), at, from)}` : ''
  // A path of this machine says nothing more than the one from the app's folder.
  const reason = text.replaceAll(`${root}/`, '')
  return new DuoError(`${display(root, file)}:${at}:${from}: ${reason} (${code})${frame}`, code)
}

/** The codes for a program that has too much of something. */
const TOO_LARGE = new Set(['E402', 'E406'])

/** `error`, and what helps when the program is only too large for the edition of the compiler that was asked. */
const larger = (compiler: string, error: DuoError): DuoError =>
  isPortable(compiler) && TOO_LARGE.has(error.code ?? '')
    ? new DuoError(
        `${error.message}\nThe portable edition of the compiler takes smaller programs than the one for Linux. Get that one from https://www.duoryn.com/get-started, and name it in \`duoryn.compiler\` of fyrqo.config.ts or in ${ENV_DUORYN} for this build.`,
        error.code,
      )
    : error

/** The outputs this process has given out: a dev server may still load an older one. */
const used = new Set<string>()
let runs = 0

/**
 * The folder in the cache with what `make` wrote for `parts`: it runs only when none has the same. `slug`: what the
 * folder is called for; the older ones with this name go.
 */
async function cached(
  config: DuoConfig,
  slug: string,
  parts: unknown,
  make: (compiler: string, dir: string) => Promise<void>,
): Promise<string> {
  const compiler = compilerFile(config)
  const version = await versionOf(compiler, config.root)
  const key = Bun.SHA256.hash(JSON.stringify([FORMAT, version, parts]), 'hex').slice(0, 16)
  const cache = cacheOf(config)
  const dir = join(cache, `${slug}-${key}`)
  used.add(dir)
  if (existsSync(dir)) return dir
  // As deep as `dir`, and its paths to the app's files are the same.
  const made = `${dir}.${process.pid}.${++runs}`
  mkdirSync(made, { recursive: true })
  try {
    await make(compiler, made)
    try {
      renameSync(made, dir)
    } catch (error) {
      // Another build was faster, with the same output.
      if (!existsSync(dir)) throw error
    }
  } finally {
    rmSync(made, { recursive: true, force: true })
  }
  for (const old of readdirSync(cache))
    if (
      old.length === basename(dir).length &&
      old.startsWith(`${slug}-`) &&
      !used.has(join(cache, old))
    )
      rmSync(join(cache, old), { recursive: true, force: true })
  return dir
}

/** Files as a part of a key: their paths from the app's folder, and their text. */
const textsOf = (root: string, sources: ReadonlyMap<string, string>): unknown[] =>
  [...sources].map(([path, text]) => [relative(root, path), text])

/** What the compiler makes of `file` (absolute), from the cache when nothing it is made of has changed. */
export async function compileDuo(config: DuoConfig, file: string): Promise<DuoOutput> {
  const { root, srcDir } = config
  // Before the files are read: that there is no compiler is the first thing to say.
  compilerFile(config)
  const sources = duoSources(file)
  const name = relative(srcDir, file)
    .replaceAll('\\', '/')
    .replace(/\.duo$/, '')
  const dir = await cached(
    config,
    duoSlug(name),
    [name, textsOf(root, sources)],
    (compiler, made) => build(config, compiler, file, made),
  )
  const doc: unknown = JSON.parse(readFileSync(join(dir, 'library.json'), 'utf8'))
  return {
    name,
    js: readFileSync(join(dir, 'library.js'), 'utf8'),
    wasm: join(dir, 'library.wasm'),
    types: readFileSync(join(dir, 'library.d.ts'), 'utf8'),
    functions: functionsOf(doc),
    shapes: shapesOf(doc, sources.get(file) ?? ''),
    sources: [...sources.keys()],
  }
}

/** A name for files: `lib-prices` of `lib/prices`. */
export const duoSlug = (name: string): string => name.replace(/[^\w.-]+/g, '-')

const texts = (list: unknown): string[] =>
  Array.isArray(list) ? list.filter((item) => typeof item === 'string') : []

const records = (of: unknown): Record<string, unknown>[] =>
  Array.isArray(of) ? of.filter(isRecord) : []

/** An `Option` with a default that is a value: only the compiler knows which. */
const PRESET = /:\s*Option<[^=}:]*=(?!\s*None\b)/

/** What `duoryn doc --json` says of the types that `source` declares. */
function shapesOf(doc: unknown, source: string): DuoShape[] {
  return records(isRecord(doc) && doc.types).flatMap((of): DuoShape[] => {
    const name = String(of.name)
    const body = new RegExp(`^\\s*(?:record|enum)\\s+${name}\\s*\\{([^}]*)`, 'm').exec(source)?.[1]
    if (body === undefined) return []
    const named = (one: Record<string, unknown>) => ({
      name: String(one.name),
      json: String(one.json),
    })
    if (of.kind === 'enum') {
      const variants = records(of.variants)
      return variants.some(({ fields }) => records(fields).length)
        ? []
        : [{ name, names: variants.map(named) }]
    }
    if (PRESET.test(body)) return []
    const fields = records(of.fields).map((one) => ({
      ...named(one),
      type: String(one.type),
      optional: one.optional === true,
    }))
    return fields.length ? [{ name, fields }] : []
  })
}

/** Reads what `duoryn doc --json` says. */
function functionsOf(doc: unknown): DuoNeeds[] {
  const listed: unknown[] = isRecord(doc) && Array.isArray(doc.functions) ? doc.functions : []
  return listed.filter(isRecord).map(({ name, parameters, result, effects }) => ({
    name: String(name),
    parameters: Array.isArray(parameters)
      ? texts(parameters.map((p) => isRecord(p) && p.name))
      : [],
    takes: Array.isArray(parameters) ? texts(parameters.map((p) => isRecord(p) && p.type)) : [],
    result: typeof result === 'string' ? result : '',
    gives: typeof result !== 'string' ? 'none' : result.startsWith('Result<') ? 'result' : 'value',
    needs: texts(effects),
  }))
}

async function build(config: DuoConfig, compiler: string, file: string, dir: string) {
  const { root } = config
  // From the app's folder, so that no path of this machine is in an error, or in the module.
  const args = [relative(root, file), '--library', '-o', relative(root, join(dir, 'library.js'))]
  const { ok, said } = await run(compiler, ['build', ...args], root)
  if (!ok) throw mistake(root, file, said)
  if (['js', 'wasm', 'd.ts'].some((end) => !isFile(join(dir, `library.${end}`))))
    throw new NoDuoryn(
      `${compiler} makes no WebAssembly: it is Duoryn's native edition, or an old one. ${HOW} or in ${ENV_DUORYN}.`,
    )
  const doc = await run(compiler, ['doc', relative(root, file), '--json'], root)
  if (!doc.ok) throw mistake(root, file, doc.said)
  writeFileSync(join(dir, 'library.json'), doc.out)
}

/**
 * A program of the generated `files`, whose main is `main`, for `system`, which is Linux on x86-64 when it is not named.
 * `sources`: the app's files in it. `name`: whose program it is, so that a build leaves those of a dev server. Returns its
 * path in the cache.
 */
export async function compileDuoProgram(
  config: DuoConfig,
  name: string,
  files: (from: string) => Record<string, string>,
  main: string,
  sources: ReadonlyMap<string, string>,
  system: System | undefined,
): Promise<string> {
  const { root } = config
  const target = await targetOf(compilerFile(config), root, system)
  const parts = [files(join(cacheOf(config), 'program')), textsOf(root, sources), target]
  // No `.duo` file has an `@` in its folder's name.
  const dir = await cached(config, `@${duoSlug(name)}`, parts, async (compiler, made) => {
    for (const [name, text] of Object.entries(files(made))) writeFileSync(join(made, name), text)
    const [from, to] = [join(made, main), join(made, 'program')].map((path) => relative(root, path))
    const { ok, said } = await run(compiler, ['build', from ?? '', ...target, '-o', to ?? ''], root)
    if (!ok) throw larger(compiler, mistake(root, join(made, main), said))
    chmodSync(join(made, 'program'), 0o755)
  })
  return join(dir, 'program')
}
