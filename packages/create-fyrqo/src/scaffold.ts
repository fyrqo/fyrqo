import { cpSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative, sep } from 'node:path'
import { hasApi, type Options, type Project, projectOptions } from './options.ts'
import {
  adapterName,
  appStyles,
  CLOUDFLARE_DEV,
  endpoint,
  extraOptions,
  ICON_DEV,
  libraries,
  PRISMORA_POLICIES,
  PWA_ICON,
  pluginsFor,
  render,
} from './parts.ts'
import { served } from './selection.ts'
import { template } from './templates.ts'
import { CHANNELS_DIR, CONTRACTS_DIR, ROUTES_DIR, SRC_DIR } from './versions.ts'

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
    'server/Cargo.toml': render('rust/Cargo.toml', { pkg, crate }),
    'server/src/lib.rs': render('rust/lib.rs', { ident }),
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

/** The starter's plugin list with those of `extras`, and the policies that Prismora's elements need. */
function withPlugins(config: string, extras: readonly string[]): string {
  const names = extras.flatMap(pluginsFor)
  const strict = "securityHeaders({ preset: 'strict' })"
  const calls = names.map((name) => `${name}()`)
  let list = `[${[strict, ...calls].join(', ')}]`
  if (extras.includes('prismora')) {
    const policies = ['fyrqo', ...PRISMORA_POLICIES].map((name) => `'${name}'`).join(', ')
    const secure = `securityHeaders({
      preset: 'strict',
      // The Trusted Types policies of Lit and Prismora: their elements need them.
      csp: { 'trusted-types': [${policies}] },
    })`
    list = `[\n    ${[secure, ...calls].join(',\n    ')},\n  ]`
  }
  return config
    .replace('{ securityHeaders }', `{ ${['securityHeaders', ...names].join(', ')} }`)
    .replace(`[${strict}]`, list)
}

function configFile(o: Project, template: string, shared?: string): string {
  let config = template
  const lines: string[] = []
  if (o.adapter !== 'bun') {
    const adapter = adapterName(o.adapter)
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
        ? [
            '  // Pages, loaders and endpoints compile to Rust. In dev the TypeScript answers until that is ready.',
          ]
        : []),
      ...(o.routes
        ? [
            '  // The routes this app serves: a path is that path and everything under it (/docs/api-mode).',
          ]
        : []),
    ]
    lines.push(`${why.join('\n')}\n  backend: { ${backend.join(', ')} },`)
  }
  if (o.kind === 'api') config = config.replace(/ {2}app: \{[\s\S]*?\n {2}\},\n/, '')
  if (o.layout === 'services') {
    const locale = o.extras.includes('i18n') ? extraOptions('i18n') : undefined
    lines.push(
      render('services/config.ts', {
        front: o.kind === 'api' ? 'status' : 'web',
        localization: locale ? `, i18n: ${locale.value}` : '',
      }).trimEnd(),
    )
  }
  if (hasApi(o.kind)) {
    const choices = { types: o.types, schema: o.schema, apiDir: o.apiDir, contractsPackage: shared }
    lines.push(`  create: ${JSON.stringify(choices)},`)
  }
  if (o.schema === 'valibot') {
    config = `import { convert } from './src/convert.ts'\n${config}`
    lines.push('  api: { toJsonSchema: convert },')
  }
  config = withPlugins(config, o.extras)
  for (const extra of o.extras) {
    if (extra === 'i18n' && o.layout === 'services') continue
    const setting = extraOptions(extra)
    if (setting) lines.push(`  ${setting.name}: ${setting.value},`)
    if (extra === 'pwa') lines.push(`  icon: '${PWA_ICON}',`)
  }
  if (!lines.length) return config
  const end = config.lastIndexOf('\n})')
  if (end < 0) throw new Error('Expected the starter config to end with defineConfig({ … })')
  return `${config.slice(0, end)}\n${lines.join('\n')}${config.slice(end)}`
}

/** The "This app" section of the starter's AGENTS.md: what this adapter and backend mean for code. */
export function agentsSetup(o: Options, app: string): string {
  const lines = ['## This app', '']
  const project = projectOptions(o)
  lines.push(
    `- ${project.layout}, ${project.kind}. Use ${project.types} for API types (${project.schema}).`,
  )
  if (hasApi(project.kind)) {
    const id = '/' + [project.apiDir, 'hello'].filter(Boolean).join('/')
    lines.push(
      served(project.routes, id)
        ? `- API example at ${project.layout === 'services' ? '/api' : ''}${id} in dev.`
        : `- The route list excludes the sample endpoint at ${id}.`,
    )
  }
  if (project.layout === 'services')
    lines.push(
      '- Use `bunx fyrqo dev --all` for the gateway and `bunx fyrqo build --all` for both outputs. Add `--parallel=2` for concurrent builds.',
      '- Use `--service <name>` when adding files. Each service owns the routes next to its server entry. See https://www.fyrqo.com/docs/services.',
    )
  if (project.extras.includes('i18n')) {
    const target = project.layout === 'services' ? ' --service web' : ''
    lines.push(
      '- Mark shared labels with `message()` and call `resolveMessage()` during render. See https://www.fyrqo.com/docs/i18n.',
      `- Run \`bunx fyrqo i18n extract${target}\`, review and commit catalogs in src/locales, then run \`bunx fyrqo i18n check${target} --ci --no-ai --no-fuzzy\`.`,
    )
  }
  if (project.extras.length)
    lines.push('- Enabled extras include ' + project.extras.join(', ') + '.')
  if (!['bun', 'static', 'cloudflare', 'rust'].includes(o.adapter))
    lines.push('Adapter: fyrqo/adapters/' + o.adapter)
  if (o.adapter === 'bun' && project.layout === 'services')
    lines.push(
      'Each service builds into its own dist/<service> directory. Use bunx fyrqo start to run the builds.',
    )
  else if (o.adapter === 'bun')
    lines.push(
      '- Adapter: Bun server (`fyrqo/adapters/bun`, the default). `bun run build` writes `dist/index.js`; run it with `bunx fyrqo start`, or `NODE_ENV=production bun dist/index.js`.',
    )
  if (o.adapter === 'static')
    lines.push(
      '- Adapter: static (`fyrqo/adapters/static`). Every page and static `GET` endpoint is prerendered to `dist/static/`, for any static host. There is no server at runtime: loaders run at build time, dynamic routes need `export const prerender = { entries: () => [...] }`, and `action`s and per-request middleware are not available.',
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
      "- Backend: Rust (`backend: { runtime: 'rust' }`). You still write TypeScript. After a save `bun run dev` answers with it at once, and with the Rust server when that is compiled (needs cargo; `bunx fyrqo dev --runtime ts` stays with Bun). `bun run build` compiles pages, layouts, loaders, actions and endpoints to Rust and lists what stays JavaScript.",
      `- \`server/\` is a Rust crate. Functions marked \`#[fyrqo::export]\` in \`server/src/lib.rs\` are imported in TS from \`'rust:${crateName(app).replaceAll('-', '_')}'\` (types: \`.fyrqo/types/rust.d.ts\`, written by \`fyrqo sync\`).`,
    )
  else lines.push('- Backend: TypeScript (`backend.runtime` `ts`, the default).')
  return lines.join('\n')
}

/** Wrangler and the Workers types: the app's own tools (never fyrqo's, RFC 0013), for typed bindings and deploys. */
export { CLOUDFLARE_DEV } from './parts.ts'

/** The toolchain new apps get: the same versions the Fyrqo repo itself is checked with (tested). */
export const DEV_DEPENDENCIES = {
  '@biomejs/biome': '^2.6.12',
  typescript: '^7.1.2',
  '@types/bun': '^1.5.0',
}

/** Each package that a new app may get, and the versions it takes. A release looks whether they have the newest. */
export const starterPackages = (): [name: string, range: string][] =>
  [DEV_DEPENDENCIES, CLOUDFLARE_DEV, ICON_DEV, ...Object.values(libraries)].flatMap((all) =>
    Object.entries<string>(all),
  )

const sharedName = '@workspace/contracts'
const format = (value: unknown) => JSON.stringify(value, null, 2) + '\n'
const pathFrom = (dir: string, file: string) => {
  const spec = relative(dir, file).split(sep).join('/')
  return spec.startsWith('../') ? spec : './' + spec
}

function put(file: string, text: string) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
}

function addApi(o: Project, root: string, shared?: string) {
  const service = o.layout === 'services'
  const src = join(root, service ? 'services/api' : SRC_DIR)
  const route = [o.apiDir, 'hello'].filter(Boolean).join('/')
  const id = '/' + route
  const target = join(src, ROUTES_DIR, route)
  const contract = join(src, CONTRACTS_DIR, route, 'contract.ts')
  const specifier = shared ? `${sharedName}/${route}/contract.ts` : pathFrom(target, contract)
  const plan = endpoint({
    id,
    methods: o.types === 'none' ? ['GET'] : ['GET', 'POST'],
    types: o.types,
    schema: o.schema,
    specifier,
    hello: true,
    ...(o.backend === 'rust' ? { crate: crateName(basename(root)).replaceAll('-', '_') } : {}),
  })
  put(join(target, '+server.ts'), plan.handler)
  if (plan.contract)
    put(shared ? join(shared, SRC_DIR, route, 'contract.ts') : contract, plan.contract)
  if (o.schema === 'valibot') put(join(root, SRC_DIR, 'convert.ts'), render('endpoint/convert.ts'))
  if (o.types === 'contracts') put(join(src, 'hooks.ts'), render('endpoint/hooks.ts'))
  if (!served(o.routes, id)) {
    put(
      join(root, 'test/hello.test.ts'),
      render('app/excluded.test.ts', {
        id,
        service: service ? "process.cwd(), { service: 'api' }" : '',
        timeout: o.backend === 'rust' ? '600_000' : '60_000',
      }),
    )
    return
  }
  put(
    join(root, 'test/hello.test.ts'),
    render('endpoint/hello.test.ts', {
      id,
      timeout: o.backend === 'rust' ? '600_000' : '60_000',
      imports: service ? "import type { Services } from 'fyrqo/client'\n" : '',
      client: service ? "<Services['api']>" : '',
      service: service ? "process.cwd(), { service: 'api' }" : '',
    }),
  )
  if (!shared && (service || (o.kind === 'app-api' && plan.contract))) {
    const lib = join(root, SRC_DIR, 'lib')
    put(
      join(lib, 'api.ts'),
      render(service ? 'endpoint/service-client.ts' : 'endpoint/client.ts', {
        contract: pathFrom(lib, contract),
        id,
      }),
    )
    if (o.kind === 'app-api')
      put(
        join(root, SRC_DIR, ROUTES_DIR, 'example/+page.tsx'),
        render('endpoint/Example.tsx', { base: service ? '/api' : '' }),
      )
  }
}

function addExtras(o: Project, dir: string) {
  const src = join(dir, SRC_DIR)
  for (const part of o.extras) {
    if (part === 'i18n') put(join(src, 'locales/es.po'), render('extras/es.po'))
    if (part === 'channel') put(join(src, CHANNELS_DIR, 'chat.ts'), render('generators/channel.ts'))
    if (part === 'store')
      put(join(src, 'stores/counter.ts'), render('generators/store.ts', { name: 'counter' }))
    if (part === 'sessions')
      put(join(src, ROUTES_DIR, 'private/+server.ts'), render('extras/guard.ts'))
  }
}

function manifest(o: Project, target: string, range: string, shared?: string) {
  return {
    name: basename(target),
    private: true,
    type: 'module',
    scripts: {
      dev: 'fyrqo dev',
      build: 'fyrqo build',
      preview: 'fyrqo preview',
      sync: 'fyrqo sync',
      typecheck: 'fyrqo sync && tsc --noEmit',
      test: 'fyrqo sync && bun test',
      lint: 'biome lint .',
    },
    dependencies: {
      fyrqo: range,
      ...libraries[o.schema],
      ...(shared ? { [sharedName]: 'workspace:*' } : {}),
      ...(o.extras.includes('prismora') ? libraries.prismora : {}),
    },
    devDependencies: {
      ...DEV_DEPENDENCIES,
      ...(o.adapter === 'cloudflare' ? CLOUDFLARE_DEV : {}),
      ...(o.extras.includes('pwa') ? ICON_DEV : {}),
    },
  }
}

function app(o: Project, target: string, version: string, range: string, shared?: string) {
  cpSync(join(import.meta.dir, '..', 'template'), target, { recursive: true })
  renameSync(join(target, '_gitignore'), join(target, '.gitignore'))
  const pkg = manifest(o, target, range, shared)
  put(join(target, 'package.json'), format(pkg))
  const config = join(target, 'fyrqo.config.ts')
  put(config, configFile(o, readFileSync(config, 'utf8'), shared ? sharedName : undefined))
  put(join(target, 'biome.json'), render('app/biome.json'))
  const agents = join(target, 'AGENTS.md')
  const setup = agentsSetup(o, basename(target))
  put(agents, readFileSync(agents, 'utf8').replace('<!-- this app -->', setup))
  const readme = join(target, 'README.md')
  put(readme, readFileSync(readme, 'utf8') + '\n' + setup + '\n')
  if (o.kind === 'api') {
    for (const file of [
      'src/routes/+page.tsx',
      'src/routes/+layout.tsx',
      'src/components/Counter.tsx',
      'src/app.css',
      'public/favicon.svg',
    ])
      rmSync(join(target, file))
  } else put(join(target, SRC_DIR, 'app.css'), appStyles(o.extras.includes('prismora')))
  const ignore = join(target, '.gitignore')
  if (o.backend === 'rust') {
    for (const [file, text] of Object.entries(rustFiles(basename(target), version)))
      put(join(target, file), text)
    put(ignore, readFileSync(ignore, 'utf8') + 'target\n')
  }
  if (o.adapter === 'cloudflare') {
    put(join(target, 'wrangler.jsonc'), wranglerStarter(workerName(basename(target))))
    put(ignore, readFileSync(ignore, 'utf8') + '.wrangler\n.dev.vars\n.dev.vars.*\n')
  }
  if (o.layout === 'services') {
    for (const folder of [SRC_DIR, 'services/api'])
      put(join(target, folder, 'server.ts'), render('services/entry.ts', { options: '' }))
    if (o.kind === 'api')
      put(join(target, SRC_DIR, ROUTES_DIR, 'status/+server.ts'), render('services/status.ts'))
  }
  if (hasApi(o.kind)) addApi(o, target, shared)
  else
    put(
      join(target, 'test/home.test.ts'),
      served(o.routes, '/')
        ? render('app/smoke.test.ts')
        : render('app/excluded.test.ts', { id: '/', service: '', timeout: '60_000' }),
    )
  addExtras(o, target)
}

function workspace(o: Project, target: string, version: string, range: string) {
  const dirs: string[] = []
  const shared = o.types === 'contracts' ? join(target, 'packages/contracts') : undefined
  if (shared) {
    put(
      join(shared, 'package.json'),
      format({
        name: sharedName,
        private: true,
        type: 'module',
        fyrqo: { contracts: true },
        exports: { './*.ts': { types: './.fyrqo/types/*.d.ts', default: './src/*.ts' } },
        dependencies: { fyrqo: range, ...libraries[o.schema] },
      }),
    )
    put(
      join(shared, 'tsconfig.json'),
      format({
        compilerOptions: {
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'Bundler',
          rootDir: SRC_DIR,
          strict: true,
          skipLibCheck: true,
          allowImportingTsExtensions: true,
        },
        include: [SRC_DIR],
      }),
    )
  }
  if (hasApi(o.kind)) {
    dirs.push('apps/api')
    app(
      {
        ...o,
        kind: 'api',
        layout: 'single',
        extras: o.extras.filter((e) => ['sessions', 'api-docs', 'channel'].includes(e)),
      },
      join(target, 'apps/api'),
      version,
      range,
      shared,
    )
  }
  if (o.kind !== 'api') {
    dirs.push('apps/web')
    const web = join(target, 'apps/web')
    app(
      {
        ...o,
        kind: o.kind === 'static' ? 'static' : 'app',
        layout: 'single',
        types: 'none',
        schema: 'none',
        extras: o.extras.filter(
          (e) => !hasApi(o.kind) || !['sessions', 'api-docs', 'channel'].includes(e),
        ),
      },
      web,
      version,
      range,
      shared,
    )
    const id = '/' + [o.apiDir, 'hello'].filter(Boolean).join('/')
    if (shared && served(o.routes, id)) {
      put(
        join(web, SRC_DIR, 'lib/api.ts'),
        render('endpoint/client.ts', { id, contract: sharedName + id + '/contract.ts' }),
      )
      put(join(web, 'test/client.test.ts'), render('endpoint/client.test.ts'))
    }
  }
  const command = (name: string) => dirs.map((dir) => `bun run --cwd ${dir} ${name}`).join(' && ')
  put(
    join(target, 'package.json'),
    format({
      name: basename(target),
      private: true,
      type: 'module',
      workspaces: shared ? ['apps/*', 'packages/*'] : ['apps/*'],
      scripts: {
        sync: 'fyrqo sync --workspace',
        dev: 'bun run --parallel --filter "./apps/*" dev',
        typecheck: 'bun run sync && ' + command('typecheck'),
        lint: command('lint') + (shared ? ' && biome lint packages/contracts/src' : ''),
        test: 'bun run sync && ' + command('test'),
        build: 'bun run sync && ' + command('build'),
      },
      devDependencies: { fyrqo: range, ...DEV_DEPENDENCIES },
    }),
  )
  put(join(target, '.gitignore'), 'node_modules\ndist\n.fyrqo\ntarget\n.env*\n!.env.example\n')
  const projects = dirs.concat(shared ? ['packages/contracts'] : [])
  const notes = render('workspace/README.md', {
    projects: projects.map((d) => '- `' + d + '`').join('\n'),
  })
  for (const name of ['README.md', 'AGENTS.md']) put(join(target, name), notes)
}

export function scaffold(input: Options, target: string, version: string) {
  if (input.template) return template(input.template, target)
  const o = projectOptions(input)
  const range = version === '0.0.0' ? 'latest' : `^${version}`
  if (o.layout === 'monorepo') workspace(o, target, version, range)
  else app(o, target, version, range)
}
