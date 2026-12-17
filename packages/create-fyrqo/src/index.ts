#!/usr/bin/env bun
/**
 * Scaffolds a Fyrqo app:
 *
 *   bun create fyrqo my-app [--adapter bun|static|cloudflare|rust] [--backend ts|rust]
 *                           [--include /api,/health] [--exclude /admin] [--yes]
 *
 * In a terminal it asks for what the flags left out (name, backend, adapter, the routes it serves); `--yes`, or no
 * terminal (CI), takes the defaults.
 *
 * `--backend rust` builds the same TS app into one native binary (no JS engine) and adds a
 * `server/` crate whose `#[fyrqo::export]` functions TS imports from `rust:<crate>`.
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { FYRQO_VERSION } from './versions.ts'

const adapters = [
  'bun',
  'static',
  'cloudflare',
  'rust',
  'node',
  'deno',
  'vercel',
  'netlify',
  'aws-lambda',
] as const
const kinds = ['app-api', 'app', 'api', 'static'] as const

export interface Options {
  kind?: (typeof kinds)[number]
  name: string
  adapter: (typeof adapters)[number]
  backend: 'ts' | 'rust'
  /** Which routes the app serves (`backend.routes`): comma-separated base paths. None: every route. */
  routes?: { include?: string[]; exclude?: string[] }
}

/** `/api,/health` as paths, each starting with `/`. */
const paths = (value: string | undefined): string[] | undefined => {
  const list = value
    ?.split(',')
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => (p.startsWith('/') ? p : `/${p}`))
  return list?.length ? list : undefined
}

const flag = (args: string[], name: string): string | undefined => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}

// Consume flag values at their positions. A project can have the same name as a flag value.
function argumentsOf(args: string[]): { name?: string } | string {
  const result: { name?: string } = {}
  const seen = new Set<string>()
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (!arg?.trim()) return 'Empty project name'
    if (!arg.startsWith('-')) {
      if (result.name) return 'Expected one project directory'
      result.name = arg
      continue
    }
    if (seen.has(arg)) return 'Repeated option: ' + arg
    seen.add(arg)
    if (arg === '--yes' || arg === '--dry-run') continue
    if (!['--adapter', '--backend', '--kind', '--exclude', '--include'].includes(arg))
      return 'Unknown option: ' + arg
    const value = args[++i]
    if (!value?.trim() || value.startsWith('-')) return arg + ' needs a value'
    if ((arg === '--include' || arg === '--exclude') && !paths(value)) return arg + ' needs a route'
  }
  return result
}

/** Asks one question and gives the answer as typed (empty: the default). */
export type Ask = (question: string) => Promise<string>

/** A choice's value and what the question shows for it. */
type Choice<T> = readonly [T, string]

/** A numbered choice: the answer's number or name picks one; empty or anything else picks the first. */
async function choose<T extends string>(
  ask: Ask,
  question: string,
  choices: readonly [Choice<T>, ...Choice<T>[]],
): Promise<T> {
  const lines = choices.map(([, label], i) => `  ${i + 1}. ${label}`).join('\n')
  const answer = (await ask(`${question}\n${lines}\n> `)).trim()
  const byNumber = choices[Number(answer) - 1]
  const byName = choices.find(([value]) => value === answer)
  return (byNumber ?? byName ?? choices[0])[0]
}

/**
 * Fills in what the flags left out by asking: the name, the backend, the adapter (those that run that backend) and
 * which routes the app serves. A flag given is not asked again.
 */
export async function askMissing(args: string[], ask: Ask): Promise<string[]> {
  const out = [...args]
  const parsed = argumentsOf(args)
  if (typeof parsed === 'string') return out
  if (!parsed.name) {
    const name = (await ask('Project name (fyrqo-app): ')).trim()
    out.unshift(name || 'fyrqo-app')
  }
  const backend =
    flag(args, '--backend') ??
    (await choose(ask, 'Server code in', [
      ['ts', 'TypeScript (Bun, Node, Deno, serverless)'],
      ['rust', 'Rust: the same app as one native binary'],
    ]))
  if (!flag(args, '--backend')) out.push('--backend', backend)
  if (!flag(args, '--adapter') && flag(args, '--kind') !== 'static')
    out.push(
      '--adapter',
      await choose(
        ask,
        'Deploy to',
        backend === 'rust'
          ? [
              ['rust', 'Your own server (the native binary)'],
              ['static', 'Static files'],
              ['cloudflare', 'Cloudflare'],
            ]
          : [
              ['bun', 'Your own server (Bun)'],
              ['static', 'Static files'],
              ['cloudflare', 'Cloudflare'],
              ['node', 'Node.js'],
              ['deno', 'Deno'],
              ['vercel', 'Vercel'],
              ['netlify', 'Netlify'],
              ['aws-lambda', 'AWS Lambda'],
            ],
      ),
    )
  if (!flag(args, '--include') && !flag(args, '--exclude')) {
    const which = await choose(ask, 'Which routes does this app serve?', [
      ['all', 'All of them (pages and API)'],
      ['include', 'Only some, for example /api (an API server)'],
      ['exclude', 'All but some'],
    ])
    if (which !== 'all') {
      const list = (await ask(`Paths, comma-separated (each covers what is under it): `)).trim()
      if (list) out.push(`--${which}`, list)
    }
  }
  return out
}

export function parseArgs(args: string[]): Options | string {
  const parsed = argumentsOf(args)
  if (typeof parsed === 'string') return parsed
  const name = parsed.name ?? 'fyrqo-app'
  const requested = flag(args, '--kind')
  const kind = kinds.find((k) => k === requested)
  if (requested && !kind) return '--kind must be ' + kinds.join(', ')
  const backend = flag(args, '--backend') ?? 'ts'
  if (backend !== 'ts' && backend !== 'rust') return '--backend must be "ts" or "rust"'
  const host =
    flag(args, '--adapter') ?? (kind === 'static' ? 'static' : backend === 'rust' ? 'rust' : 'bun')
  const adapter = adapters.find((a) => a === host)
  if (!adapter) return '--adapter must be ' + adapters.join(', ')
  if (kind === 'static' && adapter !== 'static') return '--kind static needs --adapter static'
  if ((kind === 'api' || kind === 'app-api') && adapter === 'static')
    return 'An API needs a server adapter'
  if (backend === 'rust' && !['rust', 'static', 'cloudflare'].includes(adapter))
    return 'Use --adapter rust, static or cloudflare with --backend rust'
  if (backend === 'ts' && adapter === 'rust') return 'The rust adapter needs --backend rust'
  const include = paths(flag(args, '--include'))
  const exclude = paths(flag(args, '--exclude'))
  const routes =
    include || exclude
      ? { ...(include ? { include } : {}), ...(exclude ? { exclude } : {}) }
      : undefined
  return { name, adapter, backend, ...(kind ? { kind } : {}), ...(routes ? { routes } : {}) }
}

/** A Cargo package name from the app's folder name. */
export const crateName = (app: string): string =>
  `${
    trimDashes(
      app
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^[^a-z]+/, ''),
    ) || 'app'
  }-server`

/** `s` without its leading and trailing dashes. A loop: `/-+$/` rescans a run of dashes from each one (quadratic). */
function trimDashes(s: string): string {
  let start = 0
  let end = s.length
  while (start < end && s[start] === '-') start++
  while (end > start && s[end - 1] === '-') end--
  return s.slice(start, end)
}

/** The files a Rust-backend app adds, by path. */
export function rustFiles(app: string, version = '0.1.0'): Record<string, string> {
  // The crates are released in lockstep with the CLI: same major.minor as the npm packages.
  const crate = version === '0.0.0' ? '0.1' : version.split('.').slice(0, 2).join('.')
  const pkg = crateName(app)
  const ident = pkg.replaceAll('-', '_')
  return {
    'server/Cargo.toml': `[package]
name = "${pkg}"
version = "0.1.0"
edition = "2024"
publish = false

[dependencies]
# Without the built-in plugins' features: \`fyrqo build\` turns on those the app lists.
fyrqo = { version = "${crate}", default-features = false }
serde = { version = "1", features = ["derive"] }

# Its own workspace: \`fyrqo build\` links it into the generated server crate.
[workspace]
`,
    'server/src/lib.rs': `//! Rust the TS app calls: \`import { greet } from 'rust:${ident}'\`.
//! In \`fyrqo dev\` it runs as a native addon; \`fyrqo build\` links it into the server binary.

/// A greeting (any Rust crate can be used here).
#[fyrqo::export]
pub fn greet(name: &str) -> String {
    let name = name.trim();
    format!("Hello, {}!", if name.is_empty() { "world" } else { name })
}

#[derive(serde::Serialize)]
pub struct Stats {
    pub words: usize,
    pub chars: usize,
}

/// Async functions and \`Result\` work too: an \`Err\` becomes a thrown error in TS.
#[fyrqo::export]
pub async fn stats(text: String) -> Result<Stats, String> {
    if text.len() > 10_000 {
        return Err("text too long".into());
    }
    Ok(Stats { words: text.split_whitespace().count(), chars: text.chars().count() })
}
`,
    'src/routes/api/hello/+server.ts': `import { greet, stats } from 'rust:${ident}'
import { json, type RequestContext } from 'fyrqo/server'

/** GET /api/hello?name=Ada: TS in dev, compiled to Rust by \`fyrqo build\`. */
export async function GET(ctx: RequestContext) {
  const name = ctx.url.searchParams.get('name') ?? ''
  return json({ message: await greet(name), stats: await stats(name) })
}
`,
  }
}

/** The app's `wrangler.jsonc` (the same file `fyrqo add cloudflare` writes). */
export function wranglerStarter(name: string): string {
  return `// Yours: bindings, vars, routes, crons. Fyrqo adds main, assets and the compatibility settings
// when it builds (dist/cloudflare/wrangler.json). See https://www.fyrqo.com/docs/cloudflare
{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "${name}"
  // "kv_namespaces": [{ "binding": "KV", "id": "…" }],
  // "d1_databases": [{ "binding": "DB", "database_name": "main", "database_id": "…" }]
}
`
}

/** A Worker name from the app's folder name (lowercase letters, digits and dashes). */
export const workerName = (app: string): string =>
  trimDashes(app.toLowerCase().replace(/[^a-z0-9-]+/g, '-')).slice(0, 63) || 'fyrqo-app'

function configFile(o: Options, template: string): string {
  let config = template
  const lines: string[] = []
  if (o.adapter !== 'bun') {
    const adapter = o.adapter === 'aws-lambda' ? 'awsLambdaAdapter' : o.adapter + 'Adapter'
    config = `import { ${adapter} } from 'fyrqo/adapters/${o.adapter}'\n${config}`
    lines.push(`  adapter: ${adapter}(),`)
  }
  const backend: string[] = []
  if (o.backend === 'rust') backend.push("runtime: 'rust'")
  if (o.routes) {
    const list = (ps: string[]): string =>
      `[${ps.map((p) => (/^[a-zA-Z0-9_*/.-]+$/.test(p) ? `'${p}'` : JSON.stringify(p))).join(', ')}]`
    const parts = [
      ...(o.routes.include ? [`include: ${list(o.routes.include)}`] : []),
      ...(o.routes.exclude ? [`exclude: ${list(o.routes.exclude)}`] : []),
    ]
    backend.push(`routes: { ${parts.join(', ')} }`)
  }
  if (backend.length) {
    const why = [
      ...(o.backend === 'rust'
        ? ['  // Dev runs the TS; `fyrqo build` compiles pages, loaders and endpoints to Rust.']
        : []),
      ...(o.routes
        ? [
            '  // The routes this app serves: a path is that path and everything under it (/docs/api-mode).',
          ]
        : []),
    ]
    lines.push(`${why.join('\n')}\n  backend: { ${backend.join(', ')} },`)
  }
  if (!lines.length) return config
  const end = config.lastIndexOf('\n})')
  if (end < 0) throw new Error('Expected the starter config to end with defineConfig({ … })')
  return `${config.slice(0, end)}\n${lines.join('\n')}${config.slice(end)}`
}

/** The "This app" section of the starter's AGENTS.md: what this adapter and backend mean for code. */
export function agentsSetup(o: Options, app: string): string {
  const lines = ['## This app', '']
  if (o.kind) lines.push('Project kind: ' + o.kind)
  if (!['bun', 'static', 'cloudflare', 'rust'].includes(o.adapter))
    lines.push('Adapter: fyrqo/adapters/' + o.adapter)
  if (o.adapter === 'bun')
    lines.push(
      '- Adapter: Bun server (`fyrqo/adapters/bun`, the default). `bun run build` writes `dist/index.js`; run it with `bun dist/index.js`.',
    )
  if (o.adapter === 'static')
    lines.push(
      '- Adapter: static (`fyrqo/adapters/static`). Every page and static `GET` endpoint is prerendered to `dist/static/`, for any static host. There is no server at runtime: loaders run at build time, dynamic routes need `export const entries`, and `action`s and per-request middleware are not available.',
    )
  if (o.adapter === 'cloudflare')
    lines.push(
      '- Adapter: Cloudflare Workers (`fyrqo/adapters/cloudflare`). Bindings, vars and crons go in `wrangler.jsonc`; `fyrqo sync` types them as `ctx.platform.env`, and `bun run dev` runs them locally. `bun run build` writes `dist/cloudflare/`; deploy with `bunx wrangler deploy`. Queue, cron and Durable Object code goes in `src/worker.ts`. See https://www.fyrqo.com/docs/cloudflare.',
    )
  if (o.adapter === 'rust')
    lines.push(
      '- Adapter: Rust (`fyrqo/adapters/rust`). `bun run build` writes one native binary, `dist/server/app`, plus a `Dockerfile`.',
    )
  if (o.backend === 'rust')
    lines.push(
      "- Backend: Rust (`backend: { runtime: 'rust' }`). You still write TypeScript: `bun run dev` runs it on Bun, and `bun run build` compiles pages, layouts, loaders, actions and endpoints to Rust (needs cargo). Server-side code must stay portable (see below).",
      `- \`server/\` is a Rust crate. Functions marked \`#[fyrqo::export]\` in \`server/src/lib.rs\` are imported in TS from \`'rust:${crateName(app).replaceAll('-', '_')}'\` (types: \`.fyrqo/types/rust.d.ts\`, written by \`fyrqo sync\`). See \`src/routes/api/hello/+server.ts\`.`,
    )
  else lines.push('- Backend: TypeScript (`backend.runtime` `ts`, the default).')
  return lines.join('\n')
}

/** Wrangler and the Workers types: the app's own tools (never fyrqo's, RFC 0013), for typed bindings and deploys. */
export const CLOUDFLARE_DEV = { wrangler: '^4', '@cloudflare/workers-types': '^5' }

/** The toolchain new apps get: the same versions the Fyrqo repo itself is checked with (tested). */
export const DEV_DEPENDENCIES = { typescript: '^7.0.2', '@types/bun': '^1.4.5' }

export function scaffold(o: Options, target: string, version: string): void {
  cpSync(join(import.meta.dir, '..', 'template'), target, { recursive: true })
  renameSync(join(target, '_gitignore'), join(target, '.gitignore'))
  const range = version === '0.0.0' ? 'latest' : `^${version}`
  const pkg = {
    name: basename(target),
    private: true,
    type: 'module',
    scripts: {
      dev: 'fyrqo dev',
      build: 'fyrqo build',
      preview: 'fyrqo preview',
      typecheck: 'fyrqo sync && tsc --noEmit',
    },
    // Adapters are part of fyrqo (`fyrqo/adapters/<name>`).
    dependencies: { fyrqo: range },
    devDependencies:
      o.adapter === 'cloudflare' ? { ...DEV_DEPENDENCIES, ...CLOUDFLARE_DEV } : DEV_DEPENDENCIES,
  }
  writeFileSync(join(target, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`)
  const config = join(target, 'fyrqo.config.ts')
  writeFileSync(config, configFile(o, readFileSync(config, 'utf8')))
  const agents = join(target, 'AGENTS.md')
  writeFileSync(
    agents,
    readFileSync(agents, 'utf8').replace('<!-- this app -->', agentsSetup(o, basename(target))),
  )
  if (o.kind === 'api') {
    for (const file of [
      'src/routes/+page.tsx',
      'src/routes/+layout.tsx',
      'src/components/Counter.tsx',
      'src/app.css',
      'public/favicon.svg',
    ])
      rmSync(join(target, file))
  }
  if ((o.kind === 'api' || o.kind === 'app-api') && o.backend === 'ts') {
    const dir = join(target, 'src/routes/api/hello')
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, '+server.ts'),
      "import { json } from 'fyrqo/server'\n\nexport function GET() {\n  return json({ message: 'Hello' })\n}\n",
    )
  }
  if (o.backend === 'rust') {
    for (const [file, text] of Object.entries(rustFiles(basename(target), version))) {
      if ((o.kind === 'app' || o.kind === 'static') && file.startsWith('src/routes/')) continue
      mkdirSync(dirname(join(target, file)), { recursive: true })
      writeFileSync(join(target, file), text)
    }
    writeFileSync(join(target, '.gitignore'), 'node_modules\ndist\n.fyrqo\ntarget\n')
  }
  if (o.adapter === 'cloudflare') {
    writeFileSync(join(target, 'wrangler.jsonc'), wranglerStarter(workerName(basename(target))))
    const ignore = join(target, '.gitignore')
    writeFileSync(ignore, `${readFileSync(ignore, 'utf8')}.wrangler\n.dev.vars\n`)
  }
}

export async function setup(input: string[], root?: string) {
  const interactive = Boolean(
    process.stdin.isTTY && !input.includes('--yes') && !input.includes('--dry-run'),
  )
  const args = await answers(input, interactive, root)
  const parsed = parseArgs(args)
  if (typeof parsed === 'string') throw new Error(parsed)
  const target = root ?? resolve(parsed.name)
  if (!root && existsSync(target) && readdirSync(target).length > 0)
    throw new Error(target + ' is not empty.')
  const { initialize } = await import('./initialize.ts')
  return initialize(parsed, target, FYRQO_VERSION, args.includes('--dry-run'))
}

async function answers(input: string[], interactive: boolean, root?: string) {
  const supplied = argumentsOf(input)
  if (typeof supplied === 'string') throw new Error(supplied)
  if (root && supplied.name) throw new Error('Use --root to select the project directory')
  const given = root ? [root, ...input] : input
  if (interactive) {
    const { createInterface } = await import('node:readline/promises')
    const rl = createInterface({ input: process.stdin, output: process.stdout })
    try {
      return await askMissing(given, (q) => rl.question(q))
    } finally {
      rl.close()
    }
  }
  return given
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2)
    if (args.includes('--help') || args.includes('-h'))
      console.log(
        'bun create fyrqo [directory] [--kind ' +
          kinds.join('|') +
          '] [--adapter ' +
          adapters.join('|') +
          '] [--backend ts|rust] [--include paths] [--exclude paths] [--dry-run] [--yes]',
      )
    else await setup(args)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
