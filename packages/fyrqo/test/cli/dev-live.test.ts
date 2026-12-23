import { afterAll, describe, expect, spyOn, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { changeKind, devApp, inputWatches } from '../../src/cli/dev.ts'
import { DevConfig } from '../../src/cli/dev-watch.ts'
import { linkFyrqo, projects } from './fixtures/app.ts'
import { devServer } from './fixtures/dev.ts'

const temp = mkdtempSync(join(tmpdir(), 'fyrqo-dev-inputs-'))
afterAll(() => rmSync(temp, { recursive: true, force: true }))

const file = (path: string): string => {
  const full = join(temp, path)
  mkdirSync(join(full, '..'), { recursive: true })
  writeFileSync(full, '')
  return full
}

describe('inputWatches', () => {
  const src = join(temp, 'app', 'src')
  const pub = join(temp, 'app', 'public')
  const page = file('app/src/routes/+page.tsx')
  const installed = file('app/node_modules/lib/index.js')
  const outside = file('content/intro.md.ts')
  const linkedCss = file('linked/dist/theme.css')
  const linkedJs = file('linked/dist/index.js')
  mkdirSync(pub, { recursive: true })
  // A linked package: node_modules holds a link to a folder outside the project.
  symlinkSync(join(temp, 'linked'), join(temp, 'app', 'node_modules', 'pkg'), 'dir')
  const viaLink = join(temp, 'app', 'node_modules', 'pkg', 'dist', 'theme.css')

  test('watches what the folder watchers miss, by folder, at its real path', () => {
    const got = inputWatches([page, installed, outside, linkedCss, linkedJs, viaLink], [src, pub])
    expect([...got.keys()].sort()).toEqual(
      [join(temp, 'content'), join(temp, 'linked', 'dist')].sort(),
    )
    expect([...(got.get(join(temp, 'linked', 'dist')) ?? [])].sort()).toEqual([
      'index.js',
      'theme.css',
    ])
  })

  test('leaves out files under the watched folders, installed packages and missing files', () => {
    const got = inputWatches([page, installed, join(temp, 'gone.ts')], [src, pub])
    expect(got.size).toBe(0)
  })
})

describe('changeKind', () => {
  test('only CSS: the stylesheets are swapped', () => {
    expect(changeKind(['/a/app.css', '/b/theme.css'])).toBe('css')
  })
  test('anything else: the page is updated in place', () => {
    expect(changeKind(['/a/app.css', '/a/+page.tsx'])).toBe('update')
    expect(changeKind([null])).toBe('update')
    expect(changeKind([])).toBe('update')
  })
  test('the config: the page reloads', () => {
    expect(changeKind(['/a/fyrqo.config.ts', '/a/app.css'])).toBe('reload')
    expect(changeKind(['C:\\app\\fyrqo.config.js'])).toBe('reload')
    expect(changeKind(['/a/not-fyrqo.config.tsx'])).toBe('update')
  })
})

test('a running app follows changed source and public folders and releases its exit hook', async () => {
  const { create, remove } = projects()
  const page = 'export default function Page() {return <p>page</p>}'
  const root = create({
    'fyrqo.config.ts': 'export default {}',
    'src/routes/+page.tsx': page,
    'next/routes/+page.tsx': page,
  })
  const hooks = process.listenerCount('exit')
  const app = await devApp({ root, overrides: {} })
  const edit = async (file: string, source: string, type: string) => {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error(`No ${type} after editing ${file}`)), 3000)
      app.publish = (message) => {
        if (!message.includes(`"type":"${type}"`)) return
        clearTimeout(timeout)
        resolve()
      }
      writeFileSync(join(root, file), source)
    })
  }
  try {
    await edit('fyrqo.config.ts', "export default {srcDir:'next',publicDir:'static'}", 'reload')
    await edit('next/routes/+page.tsx', page.replace('page', 'changed'), 'update')
    mkdirSync(join(root, 'static'))
    await edit('static/note.txt', 'first', 'update')
    await edit('static/note.txt', 'after', 'update')
  } finally {
    await app.stop()
    remove()
  }
  expect(process.listenerCount('exit')).toBe(hooks)
}, 15000)

test('dev refuses a body over the limit of the built server, and names the option', async () => {
  const { create, remove } = projects()
  const root = create({
    'fyrqo.config.ts': 'export default { server: { limits: { bodyBytes: 100 } } }',
    'src/routes/upload/+server.ts':
      'export const POST = async ({ request }) => Response.json({ got: (await request.arrayBuffer()).byteLength })',
  })
  const app = await devApp({ root, overrides: {} })
  const said = spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const upload = async (bytes: number, declared: boolean) => {
      const body = new Uint8Array(bytes)
      const request = new Request('http://localhost/upload', {
        method: 'POST',
        body: declared ? body : new Blob([body]).stream(),
        ...(declared ? { headers: { 'content-length': String(bytes) } } : {}),
      })
      const answer = await app.fetch(request, { upgrade: () => false, timeout: () => {} })
      return [answer?.status, await answer?.json()]
    }
    for (const declared of [true, false]) {
      expect(await upload(100, declared)).toEqual([200, { got: 100 }])
      expect(await upload(101, declared)).toMatchObject([
        413,
        { status: 413, detail: 'Request body is larger than 100 bytes' },
      ])
    }
    expect(said.mock.calls.map(([line]) => String(line).trim())).toEqual([
      'POST /upload: 413, its body is larger than server.limits.bodyBytes (100)',
      'POST /upload: 413, its body is larger than server.limits.bodyBytes (100)',
    ])
  } finally {
    said.mockRestore()
    await app.stop()
    remove()
  }
}, 15000)

test('source writes during generation are covered by the build that follows', async () => {
  const { create, remove } = projects()
  const root = create({
    'fyrqo.config.ts': 'export default {inlineCssLimit:0}',
    'src/routes/+page.tsx': 'export default function Page() {return <p>page</p>}',
    'src/app.css': 'p{color:red}',
  })
  let runs = 0
  const app = await devApp({
    root,
    overrides: {},
    generate: async () => {
      if (++runs !== 2) return false
      writeFileSync(join(root, 'src/generated.ts'), 'export const name = "updated"')
      // Model a generator that keeps working after the watcher receives its first output.
      await Bun.sleep(50)
      return true
    },
  })
  try {
    const messages: string[] = []
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Missing live updates')), 4000)
      app.publish = (message) => {
        messages.push(message)
        if (messages.length === 1) writeFileSync(join(root, 'src/app.css'), 'p{color:blue}')
        else {
          clearTimeout(timer)
          resolve()
        }
      }
      writeFileSync(join(root, 'src/change.ts'), 'export const trigger = 1')
    })
    expect(messages[1]).toContain('"type":"css"')
    expect(runs).toBe(2)
  } finally {
    await app.stop()
    remove()
  }
}, 10000)

test('dev reloads nested config imports once and ordinary page edits keep the loaded config', async () => {
  const { create, remove } = projects()
  const config = `import {appendFileSync} from 'node:fs'
    import {folder} from './config/index.ts'
    appendFileSync(import.meta.dir+'/evaluations','.')
    export default {srcDir:folder}`
  const page = (text: string) => `export default function Page(){return <p>${text}</p>}`
  const root = create({
    'fyrqo.config.ts': config,
    'config/index.ts': "export {folder} from './settings.ts'",
    'config/settings.ts': "export const folder='one'",
    'one/routes/+page.tsx': page('one'),
    'two/routes/+page.tsx': page('two'),
  })
  const app = await devApp({ root, overrides: {} })
  const edit = (file: string, source: string) =>
    new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`No update for ${file}`)), 5000)
      app.publish = (event) => {
        clearTimeout(timer)
        resolve(event)
      }
      writeFileSync(join(root, file), source)
    })
  const html = async () =>
    (
      await app.fetch(new Request('http://localhost/', { headers: { accept: 'text/html' } }), {
        upgrade: () => false,
        timeout: () => {},
      })
    )?.text()
  try {
    expect(await html()).toContain('<p>one</p>')
    expect(await edit('config/settings.ts', "export const folder='two'")).toContain('"reload"')
    expect(await html()).toContain('<p>two</p>')
    expect(await edit('fyrqo.config.ts', `${config}\n`)).toContain('"reload"')
    expect(await html()).toContain('<p>two</p>')
    expect(await edit('two/routes/+page.tsx', page('edited'))).toContain('"update"')
    expect(await html()).toContain('<p>edited</p>')
    expect(readFileSync(join(root, 'evaluations'), 'utf8')).toBe('...')
  } finally {
    await app.stop()
    remove()
  }
}, 20000)

test('a mistake in a Rust crate is shown on the page, and the server goes on', async () => {
  const { create, remove } = projects()
  const manifest = '[package]\nname = "server"\n'
  const root = create({
    'fyrqo.config.ts': 'export default {}',
    'src/routes/+page.tsx': 'export default function Page(){return <p>page</p>}',
    'server/Cargo.toml': manifest,
    'server/src/lib.rs': '#[fyrqo::export]\npub struct Half',
  })
  const app = await devApp({ root, overrides: {} })
  const edit = (file: string, source: string) =>
    new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`No update for ${file}`)), 5000)
      app.publish = (event) => {
        clearTimeout(timer)
        resolve(event)
      }
      writeFileSync(join(root, file), source)
    })
  const html = async () =>
    (
      await app.fetch(new Request('http://localhost/', { headers: { accept: 'text/html' } }), {
        upgrade: () => false,
        timeout: () => {},
      })
    )?.text()
  try {
    // At the start, then after a save, in the source and in the manifest.
    expect(await html()).toContain('lib.rs:1')
    expect(await edit('server/src/lib.rs', '// nothing yet')).toContain('"update"')
    expect(await html()).toContain('<p>page</p>')
    expect(await edit('server/src/lib.rs', '#[fyrqo::before]\npub fn a() {}')).toContain('lib.rs:1')
    expect(await edit('server/src/lib.rs', '// nothing')).toContain('"update"')
    expect(await edit('server/Cargo.toml', '[package')).toContain('Cargo.toml')
    expect(await edit('server/Cargo.toml', manifest)).toContain('"update"')
    expect(await html()).toContain('<p>page</p>')
  } finally {
    await app.stop()
    remove()
  }
}, 30000)

test('service start files follow local JSON settings and release removed imports', async () => {
  const { create, remove } = projects()
  const root = create({
    'fyrqo.config.ts': "export default {services:{site:{entry:'src/server.ts'}}}",
    'shared.json': '{"port":3123}',
    'src/server.ts':
      "import settings from '../shared.json';export default {server:{port:settings.port}}",
  })
  try {
    const settings = new DevConfig(root, {}, 'site')
    expect((await settings.read()).server.port).toBe(3123)
    writeFileSync(join(root, 'shared.json'), '{"port":3124}')
    expect((await settings.read()).server.port).toBe(3124)
    writeFileSync(join(root, 'src/server.ts'), 'export default {server:{port:3125}}')
    expect((await settings.read()).server.port).toBe(3125)
    expect(settings.files.has(join(root, 'shared.json'))).toBe(false)
  } finally {
    remove()
  }
})

test('in dev a loader hands work to the platform as in production, with `revalidate` and without', async () => {
  const { create, remove } = projects()
  const done: unknown[] = []
  Object.assign(globalThis, { fyrqoDevWork: done })
  const page = (rule: string) => `${rule}
export const loader = (ctx) => {
  ctx.platform.waitUntil(Promise.resolve().then(() => fyrqoDevWork.push([ctx.url.pathname, ctx.request.headers.get('cookie')])))
  return 'ready'
}
export default (p) => <p>{p.data}</p>
`
  const root = create({
    'src/routes/+page.tsx': page(''),
    'src/routes/kept/+page.tsx': page('export const revalidate = 60'),
  })
  const app = await devApp({ root, overrides: {} })
  try {
    for (const path of ['/', '/kept', '/kept']) {
      const headers = { accept: 'text/html', cookie: 'id=1' }
      const res = await app.fetch(new Request(`http://localhost${path}`, { headers }), {
        upgrade: () => false,
        timeout() {},
      })
      expect([res?.status, res?.headers.get('x-fyrqo-cache')]).toEqual([200, null])
      expect(await res?.text()).toContain('<p>ready</p>')
    }
  } finally {
    await app.stop()
    remove()
  }
  // Rendered for each request, and the page production would keep is made without the visitor here too.
  expect(done).toEqual([
    ['/', 'id=1'],
    ['/kept', null],
    ['/kept', null],
  ])
}, 15000)

test('pages are told when an edit changes a store, not when it changes who uses one', async () => {
  const { create, remove } = projects()
  const step = 'export const step = 1'
  const store = `import { signal } from 'fyrqo'
import { defineStore } from 'fyrqo/store'
import { step } from '../step.ts'
export const cart = defineStore('cart', () => {
  const count = signal(0)
  return { count, add: () => { count.value += step } }
})`
  const button = `import { useStore } from 'fyrqo/store'
import { cart } from '../stores/cart.ts'
export function Add() {
  const { count, add } = useStore(cart)
  return <button onClick={add}>{count.value}</button>
}`
  const root = linkFyrqo(
    create({
      'src/step.ts': step,
      'src/stores/cart.ts': store,
      'src/components/Add.tsx': button,
      'src/routes/+page.tsx': `import { Add } from '../components/Add.tsx'
export default () => <Add />`,
    }),
  )
  const dev = await devServer(root)
  const told = async (file: string, source: string): Promise<unknown> => {
    const { type, stores } = JSON.parse(await dev.edit(file, source))
    return { type, stores }
  }
  try {
    const update = (stores: boolean) => ({ type: 'update', stores })
    expect(await told('src/components/Add.tsx', button.replace('{count', 'Add {count'))).toEqual(
      update(false),
    )
    expect(
      await told(
        'src/stores/cart.ts',
        store.replace('return { count', "return { label: signal('Cart'), count"),
      ),
    ).toEqual(update(true))
    expect(await told('src/step.ts', 'export const step = 10')).toEqual(update(true))
  } finally {
    await dev.stop()
    remove()
  }
}, 15_000)
