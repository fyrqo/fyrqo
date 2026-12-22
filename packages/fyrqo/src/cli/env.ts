/**
 * Environment variables (RFC 0015): a variable is the server's unless its name carries the public prefix. Public
 * ones are inlined into both bundles at build time; the others must never be found in the browser build.
 */
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { EnvOptions } from '#compiler'
import * as d from '#config/all-defaults'
import { writeIfChanged } from './app-types.ts'

/** A declared variable. */
export interface EnvVariable {
  /** It must be set: at build time for a public variable, when the server starts for a server one. */
  required?: boolean
}

/** `env` in `fyrqo.config.ts`. */
export interface EnvConfig {
  /** Variables whose name starts with this are public. Default `FYRQO_PUBLIC_`. */
  publicPrefix?: string
  /** The public variables the app reads: typed by `fyrqo sync`; a `required` one must be set at build time. */
  public?: Record<string, EnvVariable>
  /** The variables only the server reads; a `required` one must be set when the server starts. */
  server?: Record<string, EnvVariable>
  /** Search the browser build for the values of server variables. Default `true`. */
  scan?: boolean
  /** The scan skips values shorter than this many characters: a short value is found by chance. Default 8. */
  scanMinLength?: number
}

/** `env` with every option resolved and checked. */
export interface ResolvedEnv {
  service?: string
  publicPrefix: string
  public: Record<string, Required<EnvVariable>>
  server: Record<string, Required<EnvVariable>>
  scan: boolean
  scanMinLength: number
}

/** The environment a build runs in: `process.env`, which Bun has filled from the app's `.env` files. */
export type BuildEnv = Readonly<Record<string, string | undefined>>

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

/** Fyrqo's own switches and the one variable every bundle has (`process.env.NODE_ENV`): never secrets. */
const NOT_SECRET = new Set([
  'NODE_ENV',
  d.ENV_ROUTES_INCLUDE,
  d.ENV_ROUTES_EXCLUDE,
  d.ENV_RUNTIME,
  d.ENV_STAGE,
  d.ENV_PORT,
  d.ENV_HOST,
])

const resolved = (vars: Record<string, EnvVariable> = {}): Record<string, Required<EnvVariable>> =>
  Object.fromEntries(
    Object.entries(vars).map(([name, v]) => [name, { required: v.required ?? false }]),
  )

/** `env`: defaults from `defaults.ts`, and every declared name on the side of the prefix it was declared on. */
export function resolveEnvConfig(env: EnvConfig = {}, service?: string): ResolvedEnv {
  const publicPrefix = env.publicPrefix ?? d.ENV_PUBLIC_PREFIX
  const fail = (m: string): never => {
    throw new Error(`[fyrqo] env: ${m}`)
  }
  // An empty prefix would make every variable public.
  if (!NAME.test(publicPrefix))
    fail(
      `publicPrefix "${publicPrefix}" must be a name like "${d.ENV_PUBLIC_PREFIX}" (letters, digits and _).`,
    )
  for (const name of [...Object.keys(env.public ?? {}), ...Object.keys(env.server ?? {})])
    if (!NAME.test(name)) fail(`"${name}" is not a variable name (letters, digits and _).`)
  for (const name of Object.keys(env.public ?? {}))
    if (!name.startsWith(publicPrefix))
      fail(
        `public.${name}: a public variable's name starts with "${publicPrefix}". Rename it ${publicPrefix}${name}, or declare it in env.server.`,
      )
  for (const name of Object.keys(env.server ?? {}))
    if (name.startsWith(publicPrefix))
      fail(
        `server.${name}: names starting with "${publicPrefix}" are public (inlined into browser code). Declare it in env.public, or rename it.`,
      )
  const scanMinLength = env.scanMinLength ?? d.ENV_SCAN_MIN_LENGTH
  // An empty value is "found" in every file.
  if (!Number.isInteger(scanMinLength) || scanMinLength < 1)
    fail('scanMinLength must be a whole number, 1 or more. `scan: false` turns the scan off.')
  return {
    ...(service ? { service } : {}),
    publicPrefix,
    public: resolved(env.public),
    server: resolved(env.server),
    scan: env.scan ?? d.ENV_SCAN,
    scanMinLength,
  }
}

// Restrict scoped values to keys the selected app declares. An app cannot expose its
// sibling's public variables by enumerating import.meta.env.
export function bindingsFor(config: ResolvedEnv, env: BuildEnv, keys = config.server) {
  const bindings: Record<string, string> = {}
  if (config.service)
    for (const key of Object.keys(keys)) {
      const value = env[`FYRQO_SERVICE_${config.service}__${key}`] ?? env[key]
      if (value !== undefined) Object.defineProperty(bindings, key, { value, enumerable: true })
    }
  return bindings
}

/** The public variables set in `env`, as the compiler inlines them into both bundles. */
export function publicEnv(config: ResolvedEnv, env: BuildEnv): EnvOptions {
  if (config.service)
    return { publicPrefix: config.publicPrefix, values: bindingsFor(config, env, config.public) }
  const values: Record<string, string> = {}
  for (const [name, value] of Object.entries(env))
    if (name.startsWith(config.publicPrefix) && value !== undefined) values[name] = value
  return { publicPrefix: config.publicPrefix, values }
}

/** The declared variables marked `required` that `env` does not set (unset or empty). */
export function missingEnv(
  declared: Record<string, Required<EnvVariable>>,
  env: BuildEnv,
): string[] {
  return Object.keys(declared).filter((name) => declared[name]?.required && !env[name])
}

/** Fails the build when a required public variable is not set: its value is part of the build. */
export function assertPublicEnv(config: ResolvedEnv, env: BuildEnv): void {
  const missing = missingEnv(config.public, publicEnv(config, env).values)
  if (missing.length > 0)
    throw new Error(
      `Missing required public environment variables: ${missing.join(', ')}. Their values are inlined into the build: set them when you run the build, or remove \`required\` from \`env.public\` in fyrqo.config.ts.`,
    )
}

/** The names of the server variables a server must have to start (`serve.json`'s `requiredEnv`). */
export function requiredServerEnv(config: ResolvedEnv): string[] {
  return Object.keys(config.server).filter((name) => config.server[name]?.required)
}

/** `.fyrqo/types/env.d.ts`: the declared public variables on `import.meta.env`, or `undefined` with none declared. */
export function envTypes(config: ResolvedEnv): string | undefined {
  const names = Object.keys(config.public)
  if (names.length === 0) return undefined
  const fields = names.map((name) =>
    config.public[name]?.required
      ? `  /** Required: the build fails when it is not set. */\n  readonly ${name}: string`
      : `  readonly ${name}?: string`,
  )
  return `// Written by fyrqo build/dev/sync from \`env.public\` in fyrqo.config.ts. Do not edit.
interface ImportMetaEnv {
${fields.join('\n')}
}
`
}

/** Writes `types/env.d.ts` in the work folder, or removes it when no public variable is declared any more. */
export function writeEnvTypes(workDir: string, config: ResolvedEnv): boolean {
  const file = join(workDir, 'types', 'env.d.ts')
  const text = envTypes(config)
  if (text !== undefined) return writeIfChanged(file, text)
  rmSync(file, { force: true })
  return false
}

/** The variable names the app's `.env` files (`.env`, `.env.local`, `.env.production`…) define. */
export function dotenvNames(root: string): string[] {
  if (!existsSync(root)) return []
  const names = new Set<string>()
  for (const file of readdirSync(root)) {
    if (file !== '.env' && !file.startsWith('.env.')) continue
    const path = join(root, file)
    if (!statSync(path).isFile()) continue
    for (const m of readFileSync(path, 'utf8').matchAll(
      /^[ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_]*)[ \t]*=/gm,
    ))
      if (m[1] !== undefined) names.add(m[1])
  }
  return [...names]
}

/** What a Bun process started in `dir` with `env` has as its environment: `env`, and what `dir`'s `.env` files add. */
function envIn(dir: string, env: BuildEnv): Record<string, string> | undefined {
  // Bun reads the files itself, so their names, order, quoting and `$VAR` expansion are its own.
  const child = Bun.spawnSync(
    [process.execPath, '-e', 'process.stdout.write("\\n"+JSON.stringify(process.env))'],
    { cwd: dir, env, stdout: 'pipe', stderr: 'ignore' },
  )
  if (child.exitCode !== 0) return undefined
  // The last line: a preload script of the folder may print before it.
  const line = child.stdout.toString().split('\n').pop() ?? ''
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined
  const out: Record<string, string> = {}
  for (const [name, value] of Object.entries(parsed))
    if (typeof value === 'string') out[name] = value
  return out
}

/** What `--root` changes in the environment: the variables to take out, and those to set. */
export interface AppEnv {
  remove: string[]
  set: Record<string, string>
}

/**
 * The environment of an app that is not in the current folder (`--root`). Bun has filled `env` from the `.env`
 * files of `cwd`, the folder the command was started in; the app's are in `root`. The variables `cwd`'s files
 * gave are taken out and `root`'s files are read, as if the command had been started there: a variable the
 * environment itself sets stays, and wins over a file. `undefined` when `root` is `cwd`, or can't be read.
 */
export function appEnv(root: string, cwd: string, env: BuildEnv): AppEnv | undefined {
  if (resolve(root) === resolve(cwd) || !existsSync(root)) return undefined
  // A variable `cwd`'s files define came from them when it holds the value they give it without it set.
  const names = dotenvNames(cwd).filter((name) => env[name] !== undefined)
  const without = Object.fromEntries(Object.entries(env).filter(([name]) => !names.includes(name)))
  const fromFiles = names.length > 0 ? envIn(cwd, without) : {}
  if (!fromFiles) return undefined
  const remove = names.filter((name) => env[name] === fromFiles[name])
  const base = Object.fromEntries(Object.entries(env).filter(([name]) => !remove.includes(name)))
  const inRoot = envIn(root, base)
  if (!inRoot) return undefined
  const set = Object.fromEntries(Object.entries(inRoot).filter(([name]) => !(name in base)))
  return { remove, set }
}

/** A server variable and its value at build time. */
export interface Secret {
  name: string
  value: string
}

/**
 * The server variables whose values the browser build is searched for: those the app owns (declared in
 * `env.server`, or defined in its `.env` files), set at build time and long enough not to be found by chance.
 * A value a public variable holds too (or contains) is public by declaration: it is not searched for.
 */
export function secrets(config: ResolvedEnv, root: string, env: BuildEnv): Secret[] {
  const publicValues = Object.values(publicEnv(config, env).values)
  const bindings = bindingsFor(config, env)
  const out: Secret[] = []
  for (const name of new Set([...Object.keys(config.server), ...dotenvNames(root)])) {
    const value = Object.hasOwn(bindings, name) ? bindings[name] : env[name]
    if (value === undefined || value.length < config.scanMinLength) continue
    if (name.startsWith(config.publicPrefix) || NOT_SECRET.has(name)) continue
    if (publicValues.some((v) => v.includes(value))) continue
    out.push({ name, value })
  }
  return out
}

// Decode emitted string escapes as data. Never evaluate a bundle or normalize away
// punctuation in ordinary text. One linear pass per file, independent of the secret count.
function stringEscapes(text: string) {
  const escapes: Record<string, string> = {
    n: '\n',
    t: '\t',
    b: '\b',
    r: '\r',
    f: '\f',
    v: '\v',
    '0': '\0',
  }
  return text.replace(
    /\\(?:u\{([0-9a-fA-F]{1,6})\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|(\r\n?|\n)|([\\/"'`$ntrbfv0]))/g,
    (
      all: string,
      braced: string | undefined,
      unit: string | undefined,
      hex: string | undefined,
      continuation: string | undefined,
      simple: string | undefined,
    ) => {
      if (continuation) return ''
      if (simple) return escapes[simple] ?? simple
      const code = Number.parseInt(braced ?? unit ?? hex ?? '', 16)
      return code <= 0x10ffff ? String.fromCodePoint(code) : all
    },
  )
}

/** The secrets found in the files of a browser build: as written, or as a JavaScript string literal escapes them. */
export function findSecrets(
  files: readonly { file: string; text: string }[],
  list: readonly Secret[],
): { name: string; file: string }[] {
  const found: { name: string; file: string }[] = []
  if (!list.length) return found
  for (const { file, text } of files) {
    const decoded = text.includes('\\') ? stringEscapes(text) : text
    for (const { name, value } of list)
      if (text.includes(value) || (text !== decoded && decoded.includes(value)))
        found.push({ name, file })
  }
  return found
}

/** The build error for server variables found in the browser build. It never shows a value. */
export function secretsMessage(
  found: readonly { name: string; file: string }[],
  publicPrefix: string,
): string {
  const lines = found.map(
    (f) => `✖ The value of ${f.name}, a server variable, is in the browser build: ${f.file}`,
  )
  return `${lines.join('\n')}
  The browser output was rejected. Check imported constants, JSON and ordinary text matching a credential.
  Keep secrets on the server. If a credential matches public text, replace it at the source and in the server environment.
  Only deliberately public configuration belongs under ${publicPrefix}….`
}

/** The build error for browser code that reads a variable only the server has. */
export function serverEnvMessage(
  reads: readonly { file: string; reads: readonly string[] }[],
  publicPrefix: string,
): string {
  const lines = reads.map(
    (r) =>
      `✖ ${r.file} reads ${r.reads.join(', ')}, but this code runs in the browser, where server variables do not exist.`,
  )
  return `${lines.join('\n')}
  Browser code reads only public variables, as import.meta.env.${publicPrefix}…: their values are inlined at build time.
  Read any other variable in a loader, an action or an endpoint, and pass what the page needs as data.`
}
