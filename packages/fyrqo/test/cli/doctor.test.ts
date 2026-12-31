import { afterAll, expect, test } from 'bun:test'
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeRouteTypes } from '../../src/cli/app-types.ts'
import { loadConfig } from '../../src/cli/config.ts'
import { doctor, info } from '../../src/cli/doctor.ts'
import { routeTypeSources } from '../../src/cli/route-type-sources.ts'
import { loadServices, writeServicesTypes } from '../../src/cli/service-run.ts'
import { linkFyrqo, projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

const PAGE = 'export default function Home() {\n  return <p>home</p>\n}\n'

test('a healthy project: nothing to fix', async () => {
  const root = create({
    'package.json': JSON.stringify({ dependencies: { fyrqo: '1.0.0' } }),
    'fyrqo.config.ts': 'export default {}',
    'src/routes/+page.tsx': PAGE,
    'tsconfig.json': `{
      // The types that fyrqo writes, too.
      "include": ["src", ".fyrqo/types/**/*.d.ts"],
      "compilerOptions": { "strict": true, "exactOptionalPropertyTypes": true, "jsxImportSource": "fyrqo" },
    }`,
    '.gitignore': '/dist\n.fyrqo/\n',
  })
  const config = await loadConfig(root, 'production')
  await writeRouteTypes(config.workDir, config.routesDir, routeTypeSources(config, []))
  expect(await doctor(root, '1.0.0', { bun: '1.4.5' })).toEqual([])
})

test('each problem, with its fix', async () => {
  const root = create({
    'package.json': JSON.stringify({ dependencies: { '@fyrqo/core': '0.6.0', fyrqo: '1.0.0' } }),
    'fyrqo.config.ts': 'export default {}',
    'src/routes/+page.tsx': PAGE,
    'tsconfig.json': '{ "include": ["src"] }',
    '.env': 'SECRET=x',
    '.gitignore': 'node_modules\n',
    'server/Cargo.toml':
      '[package]\nname = "api"\nversion = "0.1.0"\n\n[dependencies]\nfyrqo = "=0.9.1"\n',
    'server/src/lib.rs': '',
  })
  mkdirSync(join(root, 'node_modules', 'fyrqo'), { recursive: true })
  writeFileSync(join(root, 'node_modules', 'fyrqo', 'package.json'), '{"version":"0.9.0"}')
  const found = await doctor(root, '1.0.0', { bun: '1.3.0' })
  const messages = found.map((f) => `${f.level}: ${f.message} -> ${f.fix}`)
  for (const expected of [
    /^error: Fyrqo needs Bun 1\.4\.5 or newer, this is 1\.3\.0 -> bun upgrade$/,
    /^error: @fyrqo\/core: .* -> bunx fyrqo migrate one-package$/,
    /^warning: the fyrqo that ran is 1\.0\.0, the one installed is 0\.9\.0/,
    /^error: server\/Cargo\.toml uses the fyrqo crate 0\.9\.1, the package is 1\.0\.0 -> set fyrqo = "1\.0\.0"/,
    /^warning: the route types have not been generated/,
    /^warning: tsconfig\.json does not include \.fyrqo\/types/,
    /^error: tsconfig\.json lacks compiler options .* -> set "strict": true, "exactOptionalPropertyTypes": true, "jsx": "preserve", "jsxImportSource": "fyrqo" in "compilerOptions"$/,
    /^warning: \.fyrqo is not in \.gitignore: .* -> add \.fyrqo to \.gitignore$/,
    /^error: \.env is not in \.gitignore/,
  ])
    expect(messages.some((m) => expected.test(m))).toBe(true)
})

test('an option that does not exist is found, with what the config says', async () => {
  const root = create({ 'fyrqo.config.ts': 'export default { app: { sesion: {} } }' })
  const found = await doctor(root, '1.0.0', { bun: '1.4.5' })
  expect(found[0]?.level).toBe('error')
  expect(found[0]?.message).toContain('app.sesion')
})

test('info: versions, runtime, adapter, features; no environment values', async () => {
  process.env.FYRQO_DOCTOR_SECRET = 'hunter2-value'
  try {
    const root = create({
      'fyrqo.config.ts':
        "export default { app: { session: { store: 'kv' }, navigation: 'client' }, security: { preset: 'strict' } }",
      'src/routes/+page.tsx': PAGE,
    })
    const lines = (await info(root, '1.0.0')).join('\n')
    expect(lines).toContain('fyrqo        1.0.0')
    expect(lines).toContain(`bun          ${Bun.version}`)
    expect(lines).toContain('adapter      fyrqo/adapters/bun')
    expect(lines).toMatch(
      /features {5}client navigation, sessions \(kv\), security preset strict, csp, sri/,
    )
    expect(lines).not.toContain('hunter2')
  } finally {
    delete process.env.FYRQO_DOCTOR_SECRET
  }
})

test('doctor matches ignore rules against each file in order', async () => {
  const root = create({
    '.gitignore': '/.env*\r\n!.env\r\n.env.example\r\n.dev.vars.*\r\n.fyrqo\r\n',
    '.env': 'A=x',
    '.env.local': 'A=y',
    '.dev.vars.test': 'A=z',
    'src/routes/+page.tsx': PAGE,
  })
  const found = await doctor(root, '1.0.0', { bun: '1.4.5' })
  expect(found.find((d) => d.message.includes('.gitignore'))?.message).toStartWith(
    '.env is not in .gitignore',
  )
})

test('what fyrqo generates is ignored by a rule for the folder or for all in it', async () => {
  for (const [rules, found] of [
    ['.fyrqo', 0],
    ['/.fyrqo/', 0],
    ['.fyrqo/*', 0],
    ['**/.fyrqo/**', 0],
    ['.fyrqo\n!.fyrqo', 1],
    ['.fyrqo.json\ndist', 1],
  ] as const) {
    const root = create({ '.gitignore': rules, 'src/routes/+page.tsx': PAGE })
    const all = await doctor(root, '1.0.0', { bun: '1.4.5' })
    expect([rules, all.filter((f) => f.message.includes('.gitignore')).length]).toEqual([
      rules,
      found,
    ])
  }
})

test('init names what the files of another tool still need, and doctor finds nothing after that', async () => {
  const pkg = (dev: string) =>
    JSON.stringify({ name: 'site', scripts: { dev, lint: 'eslint .' }, dependencies: {} })
  const tsconfig = (jsx: object) =>
    JSON.stringify({
      include: ['src', '.fyrqo/types'],
      compilerOptions: { target: 'ES2023', module: 'ESNext', strict: true, noEmit: true, ...jsx },
    })
  const root = create({
    'package.json': pkg('vite'),
    'tsconfig.json': tsconfig({ jsx: 'react-jsx' }),
    '.gitignore': 'node_modules\ndist\n*.local\n',
  })
  const init = () => {
    const bin = join(import.meta.dir, '../../bin/fyrqo.ts')
    const { stdout } = Bun.spawnSync([process.execPath, bin, 'init', '--yes'], { cwd: root })
    return stdout.toString().split('Your own files still need this:\n')[1]
  }
  expect(init()).toBe(`! no script in package.json runs fyrqo
    fix: set "dev": "fyrqo dev", "build": "fyrqo build" and "preview": "fyrqo preview" in "scripts"
✗ tsconfig.json lacks compiler options that Fyrqo needs
    fix: set "exactOptionalPropertyTypes": true, "jsx": "preserve", "jsxImportSource": "fyrqo", "allowImportingTsExtensions": true in "compilerOptions"
! .fyrqo is not in .gitignore: git would take what Fyrqo generates
    fix: add .fyrqo to .gitignore
`)
  const own = async () =>
    (await doctor(root, '1.0.0', {})).filter((f) =>
      /package\.json|tsconfig|gitignore/.test(f.message),
    )
  linkFyrqo(root)
  expect(await own()).toHaveLength(3)

  writeFileSync(join(root, 'package.json'), pkg('fyrqo dev'))
  const jsx = { jsx: 'preserve', jsxImportSource: 'fyrqo', allowImportingTsExtensions: true }
  writeFileSync(join(root, 'tsconfig.json'), tsconfig({ exactOptionalPropertyTypes: true, ...jsx }))
  writeFileSync(join(root, '.gitignore'), 'node_modules\n.fyrqo\n')
  expect(await own()).toEqual([])
  expect(init()).toBeUndefined()
})

test('route types are stale when sync would write others, not when a page was edited after them', async () => {
  const root = create({ 'fyrqo.config.ts': 'export default {}', 'src/routes/+page.tsx': PAGE })
  const stale = async () =>
    (await doctor(root, '1.0.0', { bun: '1.4.5' })).some((f) => f.message.includes('route types'))
  const config = await loadConfig(root, 'production')
  await writeRouteTypes(config.workDir, config.routesDir, routeTypeSources(config, []))
  const later = new Date(Date.now() + 60_000)
  utimesSync(join(root, 'src/routes/+page.tsx'), later, later)
  expect(await stale()).toBe(false)
  mkdirSync(join(root, 'src/routes/about'))
  writeFileSync(join(root, 'src/routes/about/+page.tsx'), PAGE)
  expect(await stale()).toBe(true)
})

test('the route types of a project with named apps are those of all of them', async () => {
  const root = create({
    'fyrqo.config.ts': `export default { services: {
      web: { routes: { exclude: ['/api'] } }, api: { routes: { include: ['/api'] } },
      admin: { srcDir: 'services/admin' },
    } }`,
    'src/routes/+page.tsx': PAGE,
    'src/routes/api/+server.ts': 'export const GET = () => new Response()',
    'services/admin/routes/admin/+page.tsx': PAGE,
  })
  const stale = async () =>
    (await doctor(root, '1.0.0', { bun: '1.4.5' })).some((f) => f.message.includes('route types'))
  const { app, services } = await loadServices(root, 'dev')
  await writeServicesTypes(app, services)
  expect(await stale()).toBe(false)
  mkdirSync(join(root, 'services/admin/routes/admin/team'))
  writeFileSync(join(root, 'services/admin/routes/admin/team/+page.tsx'), PAGE)
  expect(await stale()).toBe(true)
})
