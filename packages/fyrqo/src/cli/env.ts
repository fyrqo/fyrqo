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
  d.ENV_DUORYN,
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

/** `.fyrqo/types/env.d.ts`: the declared public variables and the form on `import.meta.env`, or `undefined` without. */
export function envTypes(
  config: ResolvedEnv,
  forms: readonly (string | undefined)[] = [],
): string | undefined {
  const names = Object.keys(config.public)
  const some = forms.some((form) => form !== undefined)
  if (names.length === 0 && !some) return undefined
  const fields = names.map((name) =>
    config.public[name]?.required
      ? `  /** Required: the build fails when it is not set. */\n  readonly ${name}: string`
      : `  readonly ${name}?: string`,
  )
  if (some)
    fields.unshift(
      `  /** The form of the app that this code is built for. */\n  readonly FORM: ${forms.map((form) => JSON.stringify(form) ?? 'undefined').join(' | ')}`,
    )
  return `// Written by fyrqo build/dev/sync from \`env.public\`${some ? ' and `forms`' : ''} in fyrqo.config.ts. Do not edit.
interface ImportMetaEnv {
${fields.join('\n')}
}
`
}

/** Writes `types/env.d.ts` in the work folder, or removes it when no public variable is declared any more. */
export function writeEnvTypes(
  workDir: string,
  config: ResolvedEnv,
  forms?: readonly (string | undefined)[],
): boolean {
  const file = join(workDir, 'types', 'env.d.ts')
  const text = envTypes(config, forms)
  if (text !== undefined) return writeIfChanged(file, text)
  rmSync(file, { force: true })
  return false
}

/** The variable names the app's `.env` files (`.env`, `.env.local`, `.env.production`…) define: all, or `only` these. */
export function dotenvNames(root: string, only?: readonly string[]): string[] {
  if (!existsSync(root)) return []
  const names = new Set<string>()
  for (const file of only ?? readdirSync(root)) {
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

/** The mode whose `.env` files Bun reads: `BUN_ENV` or `NODE_ENV`, where anything but these two is `development`. */
const fileMode = (mode: string | undefined): string =>
  mode === 'production' || mode === 'test' ? mode : 'development'

/** The `.env` files Bun reads in `dir` in a mode, from the first to the one that wins. */
export function dotenvFiles(dir: string, mode: string | undefined): string[] {
  const m = fileMode(mode)
  return ['.env', `.env.${m}`, ...(m === 'test' ? [] : ['.env.local']), `.env.${m}.local`].filter(
    (file) => statSync(join(dir, file), { throwIfNoEntry: false })?.isFile(),
  )
}

/** What a Bun process started in `dir` with `env` has as its environment: `env`, and what `dir`'s `.env` files add. */
function envIn(dir: string, env: BuildEnv, flags: readonly string[] = []): Record<string, string> {
  // Bun reads the files itself, so their names, order, quoting and `$VAR` expansion are its own.
  const child = Bun.spawnSync(
    [process.execPath, ...flags, '-e', 'process.stdout.write("\\n"+JSON.stringify(process.env))'],
    { cwd: dir, env, stdout: 'pipe', stderr: 'pipe' },
  )
  // The last line: a preload script of the folder may print before it.
  const line = child.stdout.toString().split('\n').pop() ?? ''
  if (child.exitCode !== 0 || !line.startsWith('{'))
    throw new Error(
      `[fyrqo] Bun could not start in ${dir} to read its .env files:\n${child.stderr.toString().trim()}`,
    )
  const parsed: Record<string, unknown> = JSON.parse(line)
  const out: Record<string, string> = {}
  for (const [name, value] of Object.entries(parsed))
    if (typeof value === 'string') out[name] = value
  return out
}

/**
 * The environment this process was started with, before Bun added what `.env` files say. Only Linux tells;
 * `undefined` elsewhere.
 */
export function startEnv(): Record<string, string> | undefined {
  let text = ''
  try {
    text = readFileSync('/proc/self/environ', 'utf8')
  } catch {
    // Not Linux, or /proc is not there.
  }
  const entries = text.split('\0').flatMap((line) => {
    const at = line.indexOf('=')
    return at > 0 ? [[line.slice(0, at), line.slice(at + 1)] as const] : []
  })
  return entries.length > 0 ? Object.fromEntries(entries) : undefined
}

/** A command: the app it is for, where and with which environment it was started, and how it runs the app. */
export interface CommandEnv {
  root: string
  cwd: string
  /** As Bun left it: with what the `.env` files of `cwd` add. */
  env: BuildEnv
  /** As the process was started (`startEnv`), when that is known. */
  started?: BuildEnv | undefined
  /** The flags Bun itself was started with (`process.execArgv`). */
  flags?: readonly string[]
  /** `NODE_ENV` when the environment has none. */
  mode: 'development' | 'production'
}

/** The environment of a command: what to take out of the process's and what to set, and where the values come from. */
export interface AppEnv {
  remove: string[]
  set: Record<string, string>
  mode: string
  /** The app's `.env` files that count, from the first to the one that wins. */
  files: string[]
  /** The variables of these files that the environment itself sets: its value is the one used. */
  outside: string[]
}

/** `env` without `names`. */
const without = (env: BuildEnv, names: readonly string[]): BuildEnv =>
  Object.fromEntries(Object.entries(env).filter(([name]) => !names.includes(name)))

/**
 * Whether Bun was told which files to read: `bun --env-file=.env.staging …`, or none (`--no-env-file`). It read no
 * others then, and what those say counts as set by the environment itself.
 */
const named = ({ flags = [] }: CommandEnv): boolean =>
  flags.some((flag) => /^--(no-)?env-file(=|$)/.test(flag))

/** The variables that the `.env` files of `cwd` gave this process. `names`: those they define. */
function fromFiles(command: CommandEnv, names = dotenvNames(command.cwd)): string[] {
  const { cwd, env, started } = command
  if (named(command)) return []
  const set = names.filter((name) => env[name] !== undefined)
  if (started) return set.filter((name) => started[name] === undefined)
  // Where the start is not known: those that hold the value the files give them.
  const given = set.length > 0 ? envIn(cwd, without(env, set)) : {}
  return set.filter((name) => given[name] === env[name])
}

/** The environment itself, without what any `.env` file gave: for a command on another folder than this one's. */
export const ownEnv = (command: CommandEnv): BuildEnv => without(command.env, fromFiles(command))

/**
 * The environment a command works with: what the environment itself sets, then the `.env` files of the app, in the
 * command's mode. Bun has read files before the command could say which: those of `cwd`, the folder it was started in
 * (the app's are in `root`), and `.env.development` when `NODE_ENV` is not set. What they gave is taken out, and the
 * right ones are read. A `NODE_ENV` in a file decides nothing: Bun has chosen the files by then.
 */
export function appEnv(command: CommandEnv): AppEnv {
  const { root, cwd, env, started, flags = [], mode } = command
  const wanted = (e: BuildEnv): string => e.BUN_ENV ?? (e.NODE_ENV || mode)
  const names = dotenvNames(cwd)
  // Bun read the right ones: the app's folder, the command's mode, and that mode not out of a file.
  const asRead =
    !named(command) &&
    resolve(root) === resolve(cwd) &&
    !names.some((name) => name === 'NODE_ENV' || name === 'BUN_ENV') &&
    fileMode(env.BUN_ENV ?? env.NODE_ENV) === fileMode(wanted(env))
  const remove = asRead ? [] : fromFiles(command, names)
  const base = without(env, remove)
  const set: Record<string, string> = base.NODE_ENV ? {} : { NODE_ENV: mode }
  const files = existsSync(root) ? dotenvFiles(root, wanted(base)) : []
  const none = flags.filter((flag) => flag === '--no-env-file')
  if (!asRead && files.length > 0)
    for (const [name, value] of Object.entries(envIn(root, { ...base, ...set }, none)))
      if (base[name] === undefined) set[name] ??= value
  const defined = dotenvNames(root, files)
  // `env = false` in bunfig.toml: Bun reads none of them.
  const read = !defined.length || defined.some((name) => (set[name] ?? base[name]) !== undefined)
  const own = named(command) ? base : (started ?? (asRead ? {} : base))
  return {
    remove,
    set,
    mode: base.NODE_ENV || mode,
    files: read ? files : [],
    outside: read ? defined.filter((name) => own[name] !== undefined) : [],
  }
}

/** The line `fyrqo build` prints: the mode, the files that were read, and what the environment sets over them. */
export function envNote({ mode, files, outside }: AppEnv): string {
  const over = outside.length > 0 ? `; set by the environment itself: ${outside.join(', ')}` : ''
  return `environment: ${mode} (${files.join(', ') || 'no .env files'}${over})`
}

/** A server variable and its value at build time. */
export interface Secret {
  name: string
  value: string
}

/** One spelling of line breaks. An `.env` file or a host may write those of a key as `\n`, code as what they are. */
const breaks = (text: string): string => text.replace(/\\r\\n|\\[nr]|\r\n?/g, '\n')

/** Whether honest code has a text too: an address, or nothing but words (`same-origin`, `accessToken`, `/oauth2/token`). */
function isPlain(text: string): boolean {
  if (/^https?:\/\/[^@]*$/.test(text)) return true
  const path = text.startsWith('/') ? text.replace(/\d{1,2}(?=\/|$)/g, '') : text
  return path.split(/[\s_./:-]/).every((s) => /^(?:[A-Z]*|[A-Z]?[a-z]+(?:[A-Z][a-z]+)*)$/.test(s))
}

/** What is secret in a JSON value by its name (`private_key`, `clientSecret`): code may hold that part alone. */
function secretMembers(value: string): string[] {
  const found: string[] = []
  if (!/^\s*[[{]/.test(value)) return found
  try {
    JSON.parse(value, (name: string, member: unknown) => {
      const secret = /private|secret|passw|token|credential/i.test(name)
      if (secret && typeof member === 'string' && !isPlain(member)) found.push(member)
      return member
    })
  } catch {
    // Not JSON: searched for as a whole.
  }
  return found
}

/**
 * The server variables whose values the browser build is searched for: those the app owns (declared in
 * `env.server`, or defined in its `.env` files), set at build time and long enough not to be found by chance.
 * A value a public variable holds too (or contains) is public by declaration: it is not searched for.
 */
export function secrets(config: ResolvedEnv, root: string, env: BuildEnv): Secret[] {
  const publicValues = Object.values(publicEnv(config, env).values).map(breaks)
  const bindings = bindingsFor(config, env)
  const out: Secret[] = []
  for (const name of new Set([...Object.keys(config.server), ...dotenvNames(root)])) {
    const value = Object.hasOwn(bindings, name) ? bindings[name] : env[name]
    if (value === undefined || name.startsWith(config.publicPrefix) || NOT_SECRET.has(name))
      continue
    for (const part of [value, ...secretMembers(value)]) {
      const text = breaks(part).trim()
      if (text.length < config.scanMinLength || publicValues.some((v) => v.includes(text))) continue
      out.push({ name, value: text })
    }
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

/**
 * The secrets found in the files of a browser build: as written, or as a JavaScript string literal escapes them, with
 * line breaks in any spelling.
 */
export function findSecrets(
  files: readonly { file: string; text: string }[],
  list: readonly Secret[],
): { name: string; file: string }[] {
  const found: { name: string; file: string }[] = []
  if (!list.length) return found
  const values = list.map(({ name, value }) => ({ name, value: breaks(value).trim() }))
  for (const { file, text } of files) {
    const spellings = [breaks(text)]
    if (text.includes('\\')) spellings.push(breaks(stringEscapes(text)))
    const names = values.filter(({ value }) => spellings.some((s) => s.includes(value)))
    for (const name of new Set(names.map((secret) => secret.name))) found.push({ name, file })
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
