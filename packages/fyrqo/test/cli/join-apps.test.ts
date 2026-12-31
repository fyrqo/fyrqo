import { afterAll, expect, spyOn, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildServices } from '../../src/cli/build-command.ts'
import { appsInto } from '../../src/cli/join-apps.ts'
import { nearestNotFound } from '../../src/cli/preview.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

const ADAPTER = join(import.meta.dir, '../../src/adapters/static/index.ts')
const page = (text: string): string => `export default () => <p>${text}</p>\n`

const app = (admin = "into: 'web', "): string =>
  create({
    'fyrqo.config.ts': `import { staticAdapter } from ${JSON.stringify(ADAPTER)}
export default {
  adapter: staticAdapter(),
  security: { csp: { production: { 'connect-src': ["'self'", 'https://web.test'] } } },
  services: {
    web: { routes: { exclude: ['/admin'] } },
    admin: { ${admin}routes: { include: ['/admin'] }, security: { csp: { production: { 'connect-src': ["'self'", 'https://admin.test'] } } } },
  },
}
`,
    'src/routes/+page.tsx': page('the site'),
    'src/routes/+404.tsx': page('not on the site'),
    'src/routes/admin/+page.tsx': page('the workspace'),
    'src/routes/admin/orders/+page.tsx': page('orders'),
    'src/routes/admin/+404.tsx': page('not in the workspace'),
  })

const options = { sbom: false, version: '0.0.0-test' }

/** Builds the apps `names`, and gives what was said. */
async function build(root: string, names: string[] = []): Promise<string> {
  const said: string[] = []
  const spies = [spyOn(console, 'log'), spyOn(console, 'warn')].map((spy) =>
    spy.mockImplementation((line) => void said.push(String(line))),
  )
  try {
    await buildServices(root, {}, names, options)
  } finally {
    for (const spy of spies) spy.mockRestore()
  }
  return said.join('\n')
}

/** What a host that joins the values of all rules sends as the policy of `path`. */
function policyAt(headers: string, path: string): string[] {
  let on = false
  let values: string[] = []
  for (const line of headers.split('\n')) {
    if (line.startsWith('/'))
      on = line === path || (line.endsWith('/*') && path.startsWith(line.slice(0, -1)))
    else if (on && line === '  ! Content-Security-Policy') values = []
    else if (on && line.startsWith('  Content-Security-Policy: ')) values.push(line)
  }
  return values
}

test('`into`: a static app goes into the build of the app that has the address', async () => {
  const root = app()
  const dir = join(root, 'dist/web/static')
  const read = (file: string): string => readFileSync(join(dir, file), 'utf8')
  // The app alone, before the site was ever built.
  expect(await build(root, ['admin'])).toContain('admin → web: web has no build yet')
  expect(await build(root)).toContain('admin → /admin of web: ')
  const check = (): void => {
    expect(read('index.html')).toContain('the site')
    expect(read('admin.html')).toContain('the workspace')
    expect(read('admin/orders.html')).toContain('orders')
    expect(read('404.html')).toContain('not on the site')
    expect(read('admin/404.html')).toContain('not in the workspace')
    const headers = read('_headers')
    for (const [path, host] of [
      ['/', 'web'],
      ['/admin', 'admin'],
      ['/admin/orders', 'admin'],
    ] as const) {
      const policies = policyAt(headers, path)
      expect(policies).toHaveLength(1)
      expect(policies[0]).toContain(`https://${host}.test`)
    }
  }
  check()
  const headers = read('_headers')
  for (const name of ['web', 'admin']) {
    await build(root, [name])
    check()
    expect(read('_headers')).toBe(headers)
  }
  expect(nearestNotFound(dir, '/admin/gone')).toBe(join(dir, 'admin/404.html'))
  expect(nearestNotFound(dir, '/administrators')).toBe(join(dir, '404.html'))
  expect(nearestNotFound(dir, '/admin/../../../admin')).toBe(join(dir, 'admin/404.html'))
  expect(nearestNotFound(dir, '/%2e%2e/gone')).toBe(join(dir, '404.html'))
}, 60_000)

test('an app below a path has the 404 page of its folder, also without one at the root', async () => {
  const root = create({
    'fyrqo.config.ts': `import { staticAdapter } from ${JSON.stringify(ADAPTER)}
export default { adapter: staticAdapter(), services: { admin: { srcDir: 'admin' } } }
`,
    'admin/routes/admin/+page.tsx': page('the workspace'),
    'admin/routes/admin/+404.tsx': page('not in the workspace'),
  })
  await build(root)
  expect(readFileSync(join(root, 'dist/admin/static/404.html'), 'utf8')).toContain(
    'not in the workspace',
  )
}, 30_000)

test('without `into`, each app keeps its own folder', async () => {
  const root = app('')
  expect(await build(root)).not.toContain('admin →')
  expect(existsSync(join(root, 'dist/web/static/admin.html'))).toBe(false)
}, 30_000)

test('`into` names another app, which is in none itself', () => {
  expect(appsInto({ web: {}, admin: { into: 'web' }, shop: { into: 'web' } })).toEqual(
    new Map([['web', ['admin', 'shop']]]),
  )
  expect(() => appsInto({ web: {}, admin: { into: 'wbe' } })).toThrow(
    "services.admin.into: 'wbe' is no app of this project: web, admin.",
  )
  expect(() => appsInto({ web: { into: 'web' } })).toThrow('is the app itself')
  expect(() => appsInto({ web: {}, a: { into: 'web' }, b: { into: 'a' } })).toThrow(
    "services.b.into: 'a' goes into web itself. Write `into: 'web'` here too.",
  )
})
