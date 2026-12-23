/**
 * `fyrqo sync` for Cloudflare (RFC 0003 §2): Wrangler's own `wrangler types` writes the `Env`
 * interface of the app's bindings; Fyrqo turns it into `.fyrqo/types/cloudflare.d.ts`, a module
 * that imports the binding types from `@cloudflare/workers-types` (no runtime globals, so it sits
 * next to `lib.dom`) and fills in `Platform`, so `ctx.platform.env.DB` is typed.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { SRC_DIR, WORK_DIR, WORKER_ENTRY } from '#config/defaults'
import { writeIfChanged } from '#config/fs'
import { installCommand, installDocs } from '#config/packages'
import { findConfigFile, parseConfig, rebasePaths } from './config.ts'
import { scanWorker } from './worker.ts'
import { findPackage } from './wrangler.ts'

/** What `fyrqo sync` and `fyrqo dev` hand the adapter. */
export interface TypesContext {
  root: string
  /** The app's sources, where `src/worker.ts` lives. Default `<root>/src`. */
  srcDir?: string
  /** Fyrqo's work folder (`workDir` in the config), absolute. Default `<root>/.fyrqo`. */
  workDir?: string
  log: (message: string) => void
}

/** The module the binding types are imported from: types only, no globals. */
export const WORKERS_TYPES = '@cloudflare/workers-types/index.ts'

/** Shown once per process when typegen can't run. */
export const MISSING_TOOLS = `cloudflare: wrangler is not installed, so platform.env is untyped: \`${installCommand('cloudflare')}\` (${installDocs('cloudflare')})`

/** Names of the types `@cloudflare/workers-types/index.ts` exports. */
export function workersTypesExports(source: string): Set<string> {
  const names = new Set<string>()
  const re =
    /^export (?:declare )?(?:abstract )?(?:interface|type|class|const|function|enum|namespace|let|var) ([A-Za-z_$][\w$]*)/gm
  for (const m of source.matchAll(re)) names.add(m[1] as string)
  return names
}

/** TypeScript without its comments, where a word is no name. */
const uncommented = (source: string): string => source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')

/**
 * `.fyrqo/types/cloudflare-modules.d.ts`: Cloudflare's own modules (`cloudflare:workers`, `cloudflare:sockets`…) as
 * `globals` declares them, the package's `index.d.ts`. An app can't reference that file: it also replaces `Request` and
 * the other globals of `lib.dom`. `exported` says which names the module next to it has, to import here instead.
 */
export function modulesDts(globals: string, exported: (name: string) => boolean): string {
  let out = '// Written by fyrqo sync from @cloudflare/workers-types. Do not edit.\n'
  for (const [, name = '', body = ''] of globals.matchAll(
    /^declare module "(cloudflare:[\w-]+)" \{\n([\s\S]*?)^\}/gm,
  )) {
    const code = uncommented(body)
    const own = new Set(
      [...code.matchAll(/\b(?:class|interface|type|function|const|let) ([\w$]+)/g)].map(
        (m) => m[1],
      ),
    )
    const names = [...new Set(code.match(/(?<![.\w$])[A-Z][\w$]*/g))]
      .filter((n) => exported(n) && !own.has(n))
      .sort()
    const imports = names.length ? `  import { ${names.join(', ')} } from '${WORKERS_TYPES}'\n` : ''
    out += `\ndeclare module '${name}' {\n${imports}${body}}\n`
  }
  return out
}

/** The body of the `Env` interface `wrangler types` wrote (`__BaseEnv_Env` in Wrangler 4, else `Env`). */
export function envBody(dts: string, name = 'Env'): string | undefined {
  for (const iface of [`__BaseEnv_${name}`, name]) {
    // A plain search: the name is text, not a pattern (escaping only `$` left the other metacharacters live).
    const head = `interface ${iface} {`
    const at = dts.indexOf(head)
    if (at === -1) continue
    const open = at + head.length
    let depth = 0
    for (let i = open - 1; i < dts.length; i++) {
      if (dts[i] === '{') depth++
      else if (dts[i] === '}' && --depth === 0) return dts.slice(open, i).replace(/^\n|\n\s*$/g, '')
    }
  }
  return undefined
}

/** TypeScript's own names, never imported. */
const BUILTIN = new Set([
  'Array',
  'ArrayBuffer',
  'Date',
  'Map',
  'Partial',
  'Promise',
  'Readonly',
  'ReadonlyArray',
  'Record',
  'Set',
  'Uint8Array',
])

/** Type names an interface body mentions (not keys, members after a dot, strings or comments). */
export function typeNames(body: string): string[] {
  const names = new Set<string>()
  for (const line of body.split('\n')) {
    const colon = line.indexOf(':')
    if (colon < 0) continue
    const type = line
      .slice(colon + 1)
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/, '')
      .replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""')
    for (const m of type.matchAll(/(?<![.\w$])([A-Z][\w$]*)/g))
      if (!BUILTIN.has(m[1] as string)) names.add(m[1] as string)
  }
  return [...names].sort()
}

/**
 * `.fyrqo/types/cloudflare.d.ts` from `wrangler types` output. `exported` says which names
 * `@cloudflare/workers-types` has; `from` / `to` rebase `import("./worker")` paths Wrangler wrote
 * relative to its own output file.
 */
export function cloudflareDts(
  envDts: string,
  options: {
    exported: (name: string) => boolean
    source: string
    from?: string
    to?: string
  },
): string {
  const raw = envBody(envDts) ?? ''
  const body =
    options.from && options.to
      ? raw.replace(/import\((["'])(\.{1,2}\/[^"']*)\1\)/g, (_m, q: string, p: string) => {
          const moved = relative(options.to as string, resolve(options.from as string, p))
          return `import(${q}${moved.startsWith('.') ? moved : `./${moved}`}${q})`
        })
      : raw
  const imports = [
    ...new Set([
      ...typeNames(body).filter(options.exported),
      'ExecutionContext',
      'IncomingRequestCfProperties',
    ]),
  ].sort()
  const lines = body
    .split('\n')
    .map((l) => `  ${l.trim()}`)
    .filter((l) => l.trim())
  return `// Written by fyrqo sync from ${options.source} (wrangler types). Do not edit.
import type {
${imports.map((n) => `  ${n},`).join('\n')}
} from '${WORKERS_TYPES}'

/** The bindings of ${options.source}: KV, D1, R2, queues, services, vars, secrets… */
interface CloudflareEnv {
${lines.join('\n')}
}

declare global {
  /** Workers' \`Env\`, for src/worker.ts and \`import { env } from 'cloudflare:workers'\`. */
  interface Env extends CloudflareEnv {}
  namespace Cloudflare {
    interface Env extends CloudflareEnv {}
  }
}

declare module '${WORKERS_TYPES}' {
  namespace Cloudflare {
    interface Env extends CloudflareEnv {}
  }
}

declare module 'fyrqo/router' {
  interface Platform {
    /** Bindings from ${options.source}. */
    env: CloudflareEnv
    /** \`waitUntil\` for work after the response. */
    ctx: ExecutionContext
    /** Request metadata from Cloudflare (country, colo, TLS…). */
    cf: IncomingRequestCfProperties
  }
}
`
}

/** Without wrangler: \`env\` is a plain record; \`ctx\` and \`cf\` are typed if workers-types is installed. */
export function fallbackDts(workersTypes: boolean): string {
  const head = workersTypes
    ? `import type { ExecutionContext, IncomingRequestCfProperties } from '${WORKERS_TYPES}'\n`
    : 'export {}\n'
  return `// Written by fyrqo sync. Do not edit.
// ${MISSING_TOOLS.replace('cloudflare: ', '')}
${head}
declare module 'fyrqo/router' {
  interface Platform {
    env: Record<string, unknown>
    ctx: ${workersTypes ? 'ExecutionContext' : 'unknown'}
    cf: ${workersTypes ? 'IncomingRequestCfProperties' : 'unknown'}
  }
}
`
}

let warned = false

/** Files besides the config that change what `wrangler types` writes (secrets are typed from them). */
const secretFiles = (dir: string, env: string | undefined): string[] =>
  [
    '.dev.vars',
    '.env',
    '.env.local',
    ...(env ? [`.dev.vars.${env}`, `.env.${env}`, `.env.${env}.local`] : []),
  ].map((f) => join(dir, f))

/**
 * The secret files Wrangler would load for local dev, in its order: `.dev.vars.<env>` or
 * `.dev.vars` alone, else `.env`, `.env.local`, `.env.<env>`, `.env.<env>.local`. Fyrqo passes
 * them explicitly (`--env-file`, `envFiles`) when Wrangler reads a generated copy of the config.
 */
export function devVarsFiles(dir: string, env: string | undefined): string[] {
  for (const f of [...(env ? [`.dev.vars.${env}`] : []), '.dev.vars'])
    if (existsSync(join(dir, f))) return [join(dir, f)]
  return ['.env', '.env.local', ...(env ? [`.env.${env}`, `.env.${env}.local`] : [])]
    .map((f) => join(dir, f))
    .filter((f) => existsSync(f))
}

/**
 * Runs `wrangler types` for the app's config and writes `.fyrqo/types/cloudflare.d.ts`, with the declarations of
 * Cloudflare's own modules in `cloudflare-modules.d.ts` beside it. Cached by
 * a hash of the config, the secret files, the environment and the tool versions, so an unchanged
 * project never spawns Wrangler.
 */
export async function writeCloudflareTypes(
  ctx: TypesContext,
  options: { config?: string | undefined; env?: string | undefined; worker?: string | undefined },
): Promise<void> {
  const workDir = ctx.workDir ?? join(ctx.root, WORK_DIR)
  const out = join(workDir, 'types', 'cloudflare.d.ts')
  const wrangler = findPackage('wrangler', ctx.root)
  const workersTypes = findPackage('@cloudflare/workers-types', ctx.root)
  const file = findConfigFile(ctx.root, options.config)
  const exported = workersTypes
    ? workersTypesExports(readFileSync(join(workersTypes.dir, 'index.ts'), 'utf8'))
    : new Set<string>()
  const modules = join(workDir, 'types', 'cloudflare-modules.d.ts')
  const tsconfig = join(ctx.root, 'tsconfig.json')
  // An app whose `types` name the package has the declarations already: a second one is an error.
  const hasModules =
    existsSync(tsconfig) && readFileSync(tsconfig, 'utf8').includes('"@cloudflare/workers-types"')
  const writeModules = (from: string) =>
    writeIfChanged(
      modules,
      modulesDts(hasModules ? '' : readFileSync(join(from, 'index.d.ts'), 'utf8'), (n) =>
        exported.has(n),
      ),
    )
  if (!wrangler || !workersTypes) {
    if (!warned) ctx.log(MISSING_TOOLS)
    warned = true
    writeIfChanged(out, fallbackDts(!!workersTypes))
    if (workersTypes) writeModules(workersTypes.dir)
    return
  }
  const work = join(workDir, 'cloudflare')
  const envDts = join(work, 'env.d.ts')
  const stamp = join(work, 'types.hash')
  const hash = createHash('sha256')
  hash.update(`${wrangler.version}\0${workersTypes.version}\0${options.env ?? ''}\0${hasModules}\0`)
  if (file) {
    hash.update(readFileSync(file))
    for (const f of secretFiles(dirname(file), options.env))
      if (existsSync(f)) hash.update(`\0${f}\0`).update(readFileSync(f))
  }
  // With src/worker.ts, wrangler types reads it as `main`, so Durable Object namespaces and RPC
  // are typed from the real classes; then the config is a copy, and the secret files are named.
  const workerFile = join(ctx.srcDir ?? join(ctx.root, SRC_DIR), options.worker ?? WORKER_ENTRY)
  const worker = file && existsSync(workerFile) ? workerFile : undefined
  if (worker) hash.update(`\0worker\0${JSON.stringify(scanWorker(readFileSync(worker, 'utf8')))}`)
  const digest = hash.digest('hex')
  if ([out, modules, stamp].every((f) => existsSync(f)) && readFileSync(stamp, 'utf8') === digest)
    return
  mkdirSync(work, { recursive: true })
  let text = ''
  if (file) {
    let configArgs = ['-c', file]
    if (worker) {
      const typesConfig = join(work, 'wrangler.types.json')
      const raw = rebasePaths(parseConfig(readFileSync(file, 'utf8'), file), dirname(file), work)
      writeFileSync(
        typesConfig,
        JSON.stringify({ ...raw, $schema: undefined, main: relative(work, worker) }, null, 2),
      )
      configArgs = ['-c', typesConfig]
      for (const f of devVarsFiles(dirname(file), options.env)) configArgs.push('--env-file', f)
    }
    const proc = Bun.spawn(
      [
        process.execPath,
        join(wrangler.dir, 'bin', 'wrangler.js'),
        'types',
        envDts,
        ...configArgs,
        '--include-runtime=false',
        ...(options.env ? ['--env', options.env] : []),
      ],
      {
        cwd: dirname(file),
        env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' },
        stdout: 'pipe',
        stderr: 'pipe',
      },
    )
    const [code, stdout, stderr] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ])
    if (code !== 0)
      throw new Error(
        `cloudflare: wrangler types failed (exit ${code}):\n${(stderr || stdout).trim()}`,
      )
    text = readFileSync(envDts, 'utf8')
  }
  writeIfChanged(
    out,
    cloudflareDts(text, {
      exported: (n) => exported.has(n),
      source: file ? basename(file) : 'no wrangler config',
      from: work,
      to: dirname(out),
    }),
  )
  writeModules(workersTypes.dir)
  writeFileSync(stamp, digest)
}
