/**
 * Exercise actual release tarballs outside this workspace. Each case runs sequentially and has
 * its own dependency graph. Optional schema packages must never be supplied by the framework.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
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

async function pack(tmp: string, name: string) {
  const cwd = join(repo, 'packages', name)
  const pkg: unknown = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8'))
  if (!pkg || typeof pkg !== 'object' || !('version' in pkg) || typeof pkg.version !== 'string')
    throw new Error('Missing version for ' + name)
  await run(cwd, 'bun', 'pm', 'pack', '--destination', tmp, '--quiet')
  return 'file:' + join(tmp, tarballName(name, pkg.version))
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

const group = process.argv[2]
const selected = examples.filter((e) => group === e.group || group === e.name)
if (!selected.length) throw new Error('Select core, schemas, native or an example name')
const tmp = mkdtempSync(join(tmpdir(), 'fyrqo-matrix-'))
try {
  const framework = await pack(tmp, 'fyrqo')
  const starter = await pack(tmp, 'create-fyrqo')
  writeFileSync(
    join(tmp, 'package.json'),
    JSON.stringify({ private: true, dependencies: { fyrqo: framework, 'create-fyrqo': starter } }),
  )
  await run(tmp, 'bun', 'install', '--ignore-scripts')
  for (const e of selected) await example(tmp, framework, e)
} finally {
  rmSync(tmp, { force: true, recursive: true })
}
