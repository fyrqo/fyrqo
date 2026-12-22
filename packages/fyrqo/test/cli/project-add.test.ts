import { afterEach, expect, test } from 'bun:test'
import { existsSync, linkSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadConfig } from '../../src/cli/config.ts'
import { ConfigEdit } from '../../src/cli/config-edit.ts'
import { doctor, projectInfo } from '../../src/cli/doctor.ts'
import { projectCommand } from '../../src/cli/project.ts'
import { addProject } from '../../src/cli/project-add.ts'
import { writePlan } from '../../src/cli/project-files.ts'
import { starterParts } from '../../src/cli/starter.ts'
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

test('follow the authored folders through the first and subsequent service additions', async () => {
  const initial = `export default {srcDir:'app',routesDir:'pages',hooksFile:'middleware',channelsDir:'live',jobs:{dir:'queue'},create:{apiDir:'v2',schema:'zod',types:'contracts',contractsDir:'shared'}}`
  const { root, read, add } = app(initial)
  await add('service', 'files-api')
  await add('service', 'billing')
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
