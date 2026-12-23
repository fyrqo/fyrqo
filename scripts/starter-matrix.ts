/**
 * Exercise actual release tarballs outside this workspace. Each case runs sequentially and has
 * its own dependency graph. Optional schema packages must never be supplied by the framework.
 *
 *   bun scripts/starter-matrix.ts <group or name>                    packs this checkout's packages
 *   bun scripts/starter-matrix.ts <group or name> --archives <dir>   takes the files of a release
 *                                                                    (`scripts/release-files.ts`)
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ConfigEdit } from '../packages/fyrqo/src/cli/config-edit.ts'
import { isRecord } from '../packages/fyrqo/src/config/guards.ts'
import { tarballName } from './publish.ts'

const repo = resolve(import.meta.dir, '..')
interface Example {
  group: string
  name: string
  flags: string
  commands?: string[]
  init?: boolean
}
const examples: Example[] = [
  {
    group: 'core',
    name: 'default',
    flags: '',
    commands: ['g route /items/[id] --methods GET,PATCH'],
  },
  {
    group: 'core',
    name: 'pages',
    flags: '--kind app',
    init: true,
    commands: [
      'add api',
      'add contracts',
      'add sessions',
      'add pwa',
      'add api-docs',
      'add i18n',
      'add channel news',
      'add store cart',
      'add adapter node',
      'add prismora',
      'g route /people/[id] --methods GET,PATCH',
      'g page /help',
      'g island Help',
      'g layout /help',
      'g contract /health',
    ],
  },
  { group: 'core', name: 'filtered', flags: '--exclude /api' },
  { group: 'core', name: 'static-site', flags: '--kind static --with pwa' },
  {
    group: 'core',
    name: 'no-schema',
    flags: '--kind api --schema none --api-dir none --adapter deno',
  },
  {
    group: 'core',
    name: 'services',
    flags: '--layout services',
    commands: [
      'add service billing',
      'g route /items --service billing',
      'add sessions --service billing',
    ],
  },
  {
    group: 'schemas',
    name: 'workspace',
    flags: '--layout monorepo --schema zod',
    commands: ['g route /items --root apps/api'],
  },
  {
    group: 'schemas',
    name: 'valibot',
    flags: '--schema valibot --types routes --api-dir rpc --with api-docs',
  },
  { group: 'schemas', name: 'arktype', flags: '--schema arktype --kind api --with api-docs' },
  {
    group: 'schemas',
    name: 'typebox',
    flags: '--schema typebox --with i18n,pwa,api-docs,channel,store,sessions,prismora',
  },
  { group: 'schemas', name: 'worker', flags: '--adapter cloudflare' },
  { group: 'native', name: 'rust-app', flags: '--backend rust' },
]

async function run(cwd: string, ...args: string[]) {
  const status = await Bun.spawn(args, { cwd, stdio: ['ignore', 'inherit', 'inherit'] }).exited
  if (status) throw new Error(`${args.join(' ')} failed (${status}) in ${cwd}`)
}

/** A package as an app installs it: packed now, or a release's archive (`archives`). */
async function pack(tmp: string, name: string, archives: string | undefined) {
  const cwd = join(repo, 'packages', name)
  const pkg: unknown = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8'))
  if (!pkg || typeof pkg !== 'object' || !('version' in pkg) || typeof pkg.version !== 'string')
    throw new Error('Missing version for ' + name)
  const file = tarballName(name, pkg.version)
  if (archives) {
    const archive = resolve(archives, `${name}@${pkg.version}`, file)
    const released = existsSync(archive)
    console.log(
      `${name}: ${released ? archive : `${pkg.version} from npm, not part of this release`}`,
    )
    return released ? 'file:' + archive : pkg.version
  }
  await run(cwd, 'bun', 'pm', 'pack', '--destination', tmp, '--quiet')
  return 'file:' + join(tmp, file)
}

// The crates have not been released yet. Resolve both dependency edges to this checkout.
function localCrates(dir: string) {
  const crates = join(repo, 'crates')
  const toml = join(dir, 'server/Cargo.toml')
  const manifest = readFileSync(toml, 'utf8')
  writeFileSync(
    toml,
    manifest.replace(
      /fyrqo = \{ version = "[^"]+"/,
      `fyrqo = { path = ${JSON.stringify(join(crates, 'fyrqo'))}`,
    ),
  )
  const file = join(dir, 'fyrqo.config.ts')
  const edit = new ConfigEdit(readFileSync(file, 'utf8'))
  edit.add('rust', `{ fyrqo: ${JSON.stringify(crates)} }`)
  writeFileSync(file, edit.text)
}

async function example(tmp: string, framework: string, e: Example) {
  console.log('Checking starter ' + e.name)
  const cwd = join(tmp, e.name)
  const args = [cwd, '--yes', '--no-install', '--no-git', ...e.flags.split(' ').filter(Boolean)]
  if (e.init) await run(tmp, 'bun', 'run', 'fyrqo', 'init', '--root', ...args)
  else await run(tmp, 'bun', 'run', 'create-fyrqo', ...args)
  if (e.group === 'native') localCrates(cwd)
  const pkg = join(cwd, 'package.json')
  const manifest: unknown = JSON.parse(readFileSync(pkg, 'utf8'))
  if (!isRecord(manifest)) throw new Error('Expected a starter manifest')
  writeFileSync(pkg, JSON.stringify({ ...manifest, overrides: { fyrqo: framework } }))
  await run(cwd, 'bun', 'install', '--ignore-scripts')
  const bin = join(cwd, 'node_modules/fyrqo/bin/fyrqo.ts')
  for (const command of e.commands ?? []) await run(cwd, 'bun', bin, ...command.split(' '))
  for (const task of ['typecheck', 'lint', 'test', 'build']) await run(cwd, 'bun', 'run', task)
  rmSync(cwd, { recursive: true, force: true })
}

/** Install just the packed framework and Vite. Run both CLI builds and execute the output on Node. */
async function vite(tmp: string, framework: string) {
  const cwd = join(tmp, 'vite')
  mkdirSync(cwd)
  const files = {
    'package.json': JSON.stringify({
      private: true,
      type: 'module',
      dependencies: { fyrqo: framework, vite: '8.4.5' },
    }),
    'vite.config.mjs': "import { fyrqo } from 'fyrqo/vite'; export default { plugins: [fyrqo()] }",
    'index.html': '<main></main><script type="module" src="/client.tsx"></script>',
    'private.server.ts': "export const title = 'private<text>'",
    '+page.tsx': `import { signal } from 'fyrqo'
      import { title } from './private.server'
      export function loader() { return title }
      export function Button(props: { label: string }) {
        const label = signal(props.label)
        return <button onClick={() => label.value = 'done'}>Now {label.value}</button>
      }`,
    'client.tsx': `import { hydrate } from 'fyrqo/vite/client'
      import { Button } from './+page'
      hydrate(() => <Button label="ready" />, document.querySelector('main'))`,
    'server.tsx': `import { renderToString } from 'fyrqo/vite/server'
      import { Button, loader } from './+page'
      const html = await renderToString(() => <Button label={loader()} />)
      if (!html.includes('<button') || !html.includes('private&lt;text&gt;')) throw Error(html)
      export const initial = await renderToString(() => <Button label="ready" />)`,
  }
  for (const [file, text] of Object.entries(files)) writeFileSync(join(cwd, file), text)
  await run(cwd, 'bun', 'install', '--ignore-scripts')
  await run(
    cwd,
    'node',
    '--input-type=module',
    '-e',
    `
    import { createServer } from 'vite'
    const server = await createServer({ server: { middlewareMode: true, watch: null } })
    try {
      const browser = await server.transformRequest('/+page.tsx')
      if (!browser?.code.includes('__fi_Button') || browser.code.includes('private.server')) {
        throw Error('Wrong development transform')
      }
      const { initial } = await server.ssrLoadModule('/server.tsx')
      if (!initial.includes('ready')) throw Error(initial)
    } finally {
      await server.close()
    }
  `,
  )
  const cli = ['node', 'node_modules/vite/bin/vite.js', 'build']
  await run(cwd, ...cli)
  for (const file of new Bun.Glob('dist/**/*.js').scanSync(cwd)) {
    const code = readFileSync(join(cwd, file), 'utf8')
    if (code.includes('private<text>'))
      throw new Error('The Vite client bundle contains a server-only import')
    if (code.includes('[fyrqo] This element'))
      throw new Error('The Vite client bundle contains a development message')
  }
  await run(cwd, ...cli, '--ssr', 'server.tsx', '--outDir', 'ssr')
  const dom = pathToFileURL(
    Bun.resolveSync('@happy-dom/global-registrator', join(repo, 'packages/fyrqo')),
  )
  const entry = /<script[^>]+src="(\/[^"]+\.js)"/.exec(
    readFileSync(join(cwd, 'dist/index.html'), 'utf8'),
  )?.[1]
  if (!entry) throw new Error('Vite emitted no browser entry')
  await run(
    cwd,
    'node',
    '--input-type=module',
    '-e',
    `
    import { initial } from './ssr/server.js'
    import { GlobalRegistrator } from ${JSON.stringify(dom.href)}
    GlobalRegistrator.register()
    document.body.innerHTML = '<main>' + initial + '</main>'
    const button = document.querySelector('button')
    await import(${JSON.stringify(`./dist${entry}`)})
    if (button !== document.querySelector('button')) throw Error('SSR button replaced')
    if (button.textContent !== 'Now ready') throw Error('Hydration changed the text: ' + button.textContent)
    button.click()
    if (button.textContent !== 'Now done') throw Error('First click was not handled')
    await GlobalRegistrator.unregister()
  `,
  )
}

const [group, option, archives] = process.argv.slice(2)
if (option && (option !== '--archives' || !archives || !existsSync(archives)))
  throw new Error('Expected --archives <dir>')
const selected = examples.filter((e) => group === e.group || group === e.name)
if (!selected.length && group !== 'vite')
  throw new Error('Select core, schemas, native, vite or an example name')
const tmp = mkdtempSync(join(tmpdir(), 'fyrqo-matrix-'))
try {
  const framework = await pack(tmp, 'fyrqo', archives)
  if (group === 'core' || group === 'vite') await vite(tmp, framework)
  if (selected.length) {
    const starter = await pack(tmp, 'create-fyrqo', archives)
    writeFileSync(
      join(tmp, 'package.json'),
      JSON.stringify({
        private: true,
        dependencies: { fyrqo: framework, 'create-fyrqo': starter },
      }),
    )
    await run(tmp, 'bun', 'install', '--ignore-scripts')
    for (const e of selected) await example(tmp, framework, e)
  }
} finally {
  rmSync(tmp, { force: true, recursive: true })
}
