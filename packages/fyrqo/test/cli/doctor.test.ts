import { afterAll, expect, test } from 'bun:test'
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { doctor, info } from '../../src/cli/doctor.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

const PAGE = 'export default function Home() {\n  return <p>home</p>\n}\n'

test('a healthy project: nothing to fix', async () => {
  const root = create({
    'package.json': JSON.stringify({ dependencies: { fyrqo: '1.0.0' } }),
    'fyrqo.config.ts': 'export default {}',
    'src/routes/+page.tsx': PAGE,
    'tsconfig.json': '{ "include": ["src", ".fyrqo/types/**/*.d.ts"] }',
    '.fyrqo/types/routes.d.ts': '',
  })
  // The types were written after the routes.
  utimesSync(join(root, 'src/routes/+page.tsx'), 1, 1)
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
    /^error: Bun 1\.3\.0 is older .* -> bun upgrade$/,
    /^error: @fyrqo\/core: .* -> bunx fyrqo migrate one-package$/,
    /^warning: the fyrqo that ran is 1\.0\.0, the one installed is 0\.9\.0/,
    /^error: server\/Cargo\.toml uses the fyrqo crate 0\.9\.1, the package is 1\.0\.0 -> set fyrqo = "1\.0\.0"/,
    /^warning: the route types have not been generated/,
    /^warning: tsconfig\.json does not include \.fyrqo\/types/,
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
    '.gitignore': '/.env*\r\n!.env\r\n.env.example\r\n.dev.vars.*\r\n',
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
