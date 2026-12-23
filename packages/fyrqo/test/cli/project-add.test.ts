import { afterEach, expect, spyOn, test } from 'bun:test'
import { existsSync, linkSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { securityRule } from '#config/headers'
import { loadConfig } from '../../src/cli/config.ts'
import { ConfigEdit } from '../../src/cli/config-edit.ts'
import { doctor, projectInfo } from '../../src/cli/doctor.ts'
import { projectCommand } from '../../src/cli/project.ts'
import { addProject } from '../../src/cli/project-add.ts'
import { writePlan } from '../../src/cli/project-files.ts'
import { starterParts } from '../../src/cli/starter.ts'
import { allowedPolicies } from '../../src/cli/trusted-types.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterEach(remove)
function app(config: string, files: Record<string, string> = {}) {
  const root = create({ 'fyrqo.config.ts': config, 'package.json': '{"private":true}', ...files })
  symlinkSync(
    join(import.meta.dir, '../../../../examples/basic/node_modules'),
    join(root, 'node_modules'),
    'dir',
  )
  return {
    root,
    read: (name = 'fyrqo.config.ts') => readFileSync(join(root, name), 'utf8'),
    add: (...args: string[]) => projectCommand('add', [...args, '--no-install'], root),
  }
}

test('AST edits preserve Unicode, CRLF, aliases, comments, plugin order and explicit options', async () => {
  const config = `// 🧁 รูปแบบ
import { defineConfig as configure } from 'fyrqo/config'
import { securityHeaders as secure, sessions as login } from 'fyrqo/plugins'
const openapi = 1
export default configure({
  plugins: [
    secure({ preset: 'strict' }) // keep this one
  ],
  // untouched
  app: { lang: 'de' },
})
`.replaceAll('\n', '\r\n')
  const { root, read, add } = app(config)
  await add('sessions', '--dry-run')
  expect(read()).toBe(config)
  expect(existsSync(join(root, 'src/routes/private'))).toBe(false)
  await add('sessions')
  await add('api-docs')
  const text = read()
  expect(text).toContain("secure({ preset: 'strict' }), // keep this one\r\n    login(),")
  expect(text).toContain('openapi as openapi2')
  expect(text).toContain("// untouched\r\n  app: { lang: 'de' }")
  expect(text.replaceAll('\r\n', '')).not.toContain('\n')
  await add('sessions')
  await add('api-docs')
  expect(read()).toBe(text)
  const loaded = await loadConfig(root, 'dev')
  expect(loaded.api.docs).toBeTruthy()
  expect(loaded.app.session).toBeTruthy()
})

test('`add pwa` sets the icon of the starter too, also in an app that has `pwa` already', async () => {
  const pkg = '{"name":"shop","private":true}'
  const icon = {
    'package.json': pkg,
    'public/favicon.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
  }
  for (const config of ['export default {}', 'export default {pwa: {}}']) {
    const { root, read, add } = app(config, icon)
    await add('pwa')
    const loaded = await loadConfig(root)
    expect(loaded.pwa).toBeDefined()
    expect(loaded.icon?.src).toBe(join(root, 'public/favicon.svg'))
    expect(JSON.parse(read('package.json')).devDependencies).toHaveProperty(['@resvg/resvg-wasm'])
    const text = read()
    await add('pwa')
    expect(read()).toBe(text)
  }
  // No such file, or an icon of the app's own: nothing to add but `pwa`.
  const plain = app('export default {}', { 'package.json': pkg })
  await plain.add('pwa')
  expect(plain.read()).toBe('export default {pwa: {}}')
  expect(plain.read('package.json')).toBe(pkg)
  const own = app("export default { icon: 'logo.png' }", icon)
  await own.add('pwa')
  expect(own.read()).toBe("export default { pwa: {}, icon: 'logo.png' }")
})

test('follow the authored folders through the first and subsequent service additions', async () => {
  const initial = `export default {srcDir:'app',routesDir:'pages',hooksFile:'middleware',channelsDir:'live',jobs:{dir:'queue'},create:{apiDir:'v2',schema:'zod',types:'contracts',contractsDir:'shared'}}`
  const { root, read, add } = app(initial)
  const log = spyOn(console, 'log').mockImplementation(() => {})
  await add('service', 'files-api')
  // The app is built into another folder from now on: said once, by the command that changes it.
  const moved =
    'It builds into dist/main instead of dist: start it from there, or with fyrqo start main'
  expect(log.mock.calls.join('\n')).toContain(moved)
  log.mockClear()
  await add('service', 'billing')
  expect(log.mock.calls.join('\n')).not.toContain('instead of dist')
  log.mockRestore()
  expect(Object.keys((await loadConfig(root, 'dev')).services)).toEqual([
    'main',
    'files-api',
    'billing',
  ])
  const main = await loadConfig(root, 'dev', {}, 'main')
  expect(main.routesDir).toBe(join(root, 'app/pages'))
  expect(main.hooksFile).toBe(join(root, 'app/middleware'))
  expect(main.channelsDir).toBe(join(root, 'app/live'))
  expect(main.jobsDir).toBe(join(root, 'app/queue'))
  await expect(add('pwa')).rejects.toThrow('Choose a service')
  await expect(add('service', '3')).rejects.toThrow('nonnumeric')
  await add('i18n', '--service', 'main')
  await add('channel', 'chat', '--service', 'main')
  expect(read('app/server.ts')).toContain('app/locales')
  expect(read('app/live/chat.ts')).toContain('export')
  await projectCommand(
    'g',
    ['route', '/users/[id]', '--service', 'files-api', '--methods', 'GET,PATCH'],
    root,
  )
  expect(read('services/files-api/shared/v2/users/[id]/contract.ts')).toContain("from 'zod'")
  expect(read('services/files-api/routes/v2/users/[id]/+server.ts')).toContain('implement')
  expect(read('services/files-api/routes/v2/users/[id]/server.test.ts')).toContain(
    'PATCH /v2/users/[id]',
  )
  expect((await projectInfo(root, '1')).services[0]?.features).toContain('i18n (2 locales)')
  expect((await doctor(root, '1')).some((f) => f.message.includes('service types'))).toBe(true)
})

test('adding a design system keeps a generated theme in a custom routes directory', async () => {
  const css = '.custom { color: var(--pm-color-fg) }'
  const layout = "import '@prismora/elements/css/foundation-core.css'\nimport '../brand.css'\n"
  const { read, add } = app("export default {srcDir:'app',routesDir:'pages'}", {
    'app/pages/+layout.tsx': layout,
    'app/app.css': css,
  })
  await add('prismora')
  await add('prismora')
  expect(read('app/app.css')).toBe(css)
  expect(read('app/pages/+layout.tsx')).toBe(layout)
  expect(read('package.json')).toContain('@prismora/elements')
})

test('`add prismora` allows the policies its elements make, wherever a list names the allowed ones', async () => {
  const secure = "import { securityHeaders as secure } from 'fyrqo/plugins'\n"
  const named = ['fyrqo', 'lit-html', 'prismora']
  const cases: [config: string, allowed: string[] | undefined][] = [
    [`${secure}export default { plugins: [secure({ preset: 'strict' })] }`, named],
    [`${secure}export default { plugins: [secure({ preset: 'strict', csp: true })] }`, named],
    [
      `${secure}export default { plugins: [secure({ csp: { 'img-src': ["'self'"] }, preset: 'strict' })] }`,
      named,
    ],
    [
      `${secure}export default {\n  plugins: [\n    secure({\n      preset: 'strict',\n      csp: { 'trusted-types': ['fyrqo', 'mine', 'lit-html'] },\n    }),\n  ],\n}\n`,
      ['fyrqo', 'mine', 'lit-html', 'prismora'],
    ],
    // The strict preset is not what matters: a list is.
    [
      `${secure}export default { plugins: [secure({ csp: { 'trusted-types': ['fyrqo'] } })] }`,
      named,
    ],
    ["export default { security: { preset: 'strict' } }", named],
    // No list, or one that allows every name: nothing to add.
    ['export default {}', undefined],
    [`${secure}export default { plugins: [secure({ preset: 'strict', csp: false })] }`, undefined],
    [
      `${secure}export default { plugins: [secure({ preset: 'strict', csp: { 'trusted-types': ['*'] } })] }`,
      undefined,
    ],
    [`${secure}export default { plugins: [secure({ csp: true, sri: true })] }`, undefined],
  ]
  for (const [config, allowed] of cases) {
    const { root, read, add } = app(config)
    await add('prismora', '--dry-run')
    expect(read()).toBe(config)
    await add('prismora')
    const text = read()
    if (!allowed) expect(text).toBe(config)
    const { security } = await loadConfig(root)
    expect({
      config,
      allowed: allowedPolicies([securityRule(security, 'production', [])]),
    }).toEqual({ config, allowed })
    await add('prismora')
    expect(read()).toBe(text)
  }
})

test('a service gets the policies where its headers are written: in its own file, or for the project', async () => {
  const secure = "import { securityHeaders } from 'fyrqo/plugins'\n"
  const strict = "plugins: [securityHeaders({ preset: 'strict' })]"
  const entry = 'services/web/server.ts'
  const services = `services: { web: { entry: '${entry}' } }`
  const cases: [config: string, start: string | undefined, edited: string][] = [
    [`${secure}export default { ${strict}, ${services} }`, 'defineService({})', 'fyrqo.config.ts'],
    [`export default { ${services} }`, `defineService({ ${strict} })`, entry],
    [`${secure}export default { ${strict}, services: { web: {} } }`, undefined, 'fyrqo.config.ts'],
    [`${secure}export default { services: { web: { ${strict} } } }`, undefined, 'fyrqo.config.ts'],
  ]
  for (const [config, start, edited] of cases) {
    const source = `import { defineService } from 'fyrqo/server'\n${secure}export default ${start}\n`
    const { root, read, add } = app(config, start ? { [entry]: source } : {})
    await add('prismora', '--service', 'web')
    expect(read(edited)).toContain("csp: { 'trusted-types': ['fyrqo', 'lit-html', 'prismora'] }")
    if (edited !== 'fyrqo.config.ts') expect(read()).toBe(config)
    else if (start) expect(read(entry)).toBe(source)
    const { security } = await loadConfig(root, 'production', {}, 'web')
    expect(allowedPolicies([securityRule(security, 'production', [])])).toContain('prismora')
  }
})

test('a policy that cannot be edited stays as it is, and the line to add is printed', async () => {
  const secure = "import { securityHeaders } from 'fyrqo/plugins'\n"
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  try {
    for (const config of [
      `${secure}const options = { preset: 'strict' }\nexport default { plugins: [securityHeaders({ ...options })] }`,
      `${secure}export default { plugins: [securityHeaders({ preset: 'strict', csp: { production: true } })] }`,
      `${secure}const names = ['fyrqo']\nexport default { plugins: [securityHeaders({ csp: { 'trusted-types': names } })] }`,
    ]) {
      warn.mockClear()
      const { read, add } = app(config)
      await add('prismora')
      expect(read()).toBe(config)
      expect(read('package.json')).toContain('@prismora/elements')
      const lines = warn.mock.calls.map(([line]) => String(line))
      expect(lines.filter((line) => line.includes("'lit-html', 'prismora'"))).toHaveLength(1)
    }
  } finally {
    warn.mockRestore()
  }
})

test('switching an unmodified starter to a generated theme keeps token rules without a second palette', async () => {
  const parts = await starterParts()
  for (const themed of [false, true]) {
    const { read, add } = app('export default {}', {
      'src/routes/+layout.tsx': "import '../prismora.theme.css'",
      'src/app.css': parts.appStyles(themed),
    })
    await add('prismora')
    const css = read('src/app.css')
    expect(css).not.toContain('@import')
    expect(css).toContain('--pm-color-accent-on-solid')
    expect(css).toContain('button:focus-visible')
    await add('prismora')
    expect(read('src/app.css')).toBe(css)
  }
})

test('the stylesheet of an older starter, with no layer, gets the tokens too', async () => {
  const parts = await starterParts()
  const older = parts
    .appStyles(false)
    .replace(/^\/\*.*\n/m, '')
    .replace(/@layer base \{\n([\s\S]*?)\n\}/g, (_, rules: string) => rules.replace(/^ {2}/gm, ''))
  expect(older).not.toContain('@layer')
  const { read, add } = app('export default {}', { 'src/app.css': older })
  await add('prismora')
  expect(read('src/app.css')).toBe(parts.appStyles(true))
  const own = older.replace('42rem', '60rem')
  const authored = app('export default {}', { 'src/app.css': own })
  await authored.add('prismora')
  expect(authored.read('src/app.css')).toBe('@import "@prismora/elements/css/theme.css";\n' + own)
})

test('only real theme imports count, including ordered layers and quoted URLs', async () => {
  for (const suffix of ['', '/foundation.css', '/foundation-core.css', '/core.css', '/theme.css']) {
    const css = `@layer base, page;\n@import url("@prismora/elements/css${suffix}") layer(base);`
    const { read, add } = app('export default {}', { 'src/app.css': css })
    await add('prismora')
    expect(read('src/app.css')).toBe(css)
  }
  const css = `/* @import '@prismora/elements/css'; */\n@import '@prismora/elements/css/components/button.css';\na::before {content:"@import '@prismora/elements/css/theme.css';"}`
  const { read, add } = app('export default {}', {
    'src/routes/+layout.tsx': "// import '@prismora/elements/css/foundation-core.css'",
    'src/app.css': css,
  })
  await add('prismora')
  expect(read('src/app.css')).toBe('@import "@prismora/elements/css/theme.css";\n' + css)
})

test('safe additions respect existing styles and dependency pins, and keep adapter choices', async () => {
  const css = '@charset "UTF-8";\n/* custom */\n.box{color:rebeccapurple}'
  const pkg = '{"dependencies":{"@prismora/elements":"workspace:*"}}'
  const { read, add } = app('export default {}', { 'package.json': pkg, 'src/app.css': css })
  await add('prismora')
  await add('prismora')
  expect(read('src/app.css')).toBe(
    css.replace('/* custom */', '@import "@prismora/elements/css/theme.css";\n/* custom */'),
  )
  expect(read('package.json')).toBe(pkg)
  await add('adapter', 'static')
  await expect(add('api')).rejects.toThrow('server adapter')
  await expect(add('adapter', 'node')).rejects.toThrow('existing adapter')
  expect(read()).not.toContain('nodeAdapter')
})

test('ambiguous changes leave the project intact, including a failure late in the file plan', async () => {
  const before = 'export default {create:{types:"none",schema:"none"}}'
  const { root, add, read } = app(before, { 'src/routes/api/status/+server.ts': '// mine' })
  await expect(add('contracts')).rejects.toThrow('overwrite')
  expect(read()).toBe(before)
  expect(existsSync(join(root, 'src/contracts'))).toBe(false)
  await expect(add('store', '../bad')).rejects.toThrow('identifier')
  await expect(add('pwa', '--unknown')).rejects.toThrow('Usage')
  await expect(addProject(root, ['adapter', 'missing'], false, false)).rejects.toThrow(
    'Choose an adapter',
  )
  const file = join(root, 'fyrqo.config.ts')
  linkSync(file, join(root, 'another.ts'))
  expect(() => writePlan(root, [{ file, before, source: 'new' }], false)).toThrow('overwrite')
  for (const text of [
    'export default {...pick}',
    'export default {[key]:true}',
    'export default make({})',
    'export default {pwa:true,pwa:false}',
  ]) {
    const edit = new ConfigEdit(text)
    expect(() => edit.add('pwa', '{}')).toThrow()
    expect(edit.text).toBe(text)
  }
})

test('adding API and contracts updates explicit generator choices without modifying existing handlers', async () => {
  const { add, read, root } = app(
    'export default {create:{types:"none",schema:"none",apiDir:"rpc"},api:{base:"/v1"}}',
  )
  await add('api')
  const old = read('src/routes/rpc/hello/+server.ts')
  expect(old).not.toContain("from 'fyrqo/openapi'")
  await add('contracts')
  expect(read('src/routes/rpc/hello/+server.ts')).toBe(old)
  expect(read('src/contracts/rpc/status/contract.ts')).toContain("path: '/v1/rpc/status'")
  await projectCommand('generate', ['route', '/rpc/tasks'], root)
  expect(read('src/contracts/rpc/tasks/contract.ts')).toContain("path: '/v1/rpc/tasks'")
  const file = join(root, 'other')
  writeFileSync(file, 'new')
  expect(() => writePlan(root, [{ file, before: 'old', source: 'edited' }], false)).toThrow()
  expect(read('other')).toBe('new')
})

test('add reuses namespace plugin calls and keeps their options', async () => {
  const config = `import * as features from 'fyrqo/plugins'
export default {plugins:[features.sessions({maxAge:60})]}`
  const { read, add } = app(config)
  await add('sessions')
  expect(read()).toBe(config)
})
