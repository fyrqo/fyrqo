import { afterAll, describe, expect, spyOn, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ClientManifest } from '../../src/server/index.ts'
import { buildApp, buildError, PAGE, projects } from './fixtures/app.ts'
import { devServer } from './fixtures/dev.ts'

const { create, remove } = projects()
afterAll(remove)

/** An app whose button runs `click`. */
const app = (click: string, files: Record<string, string> = {}): string =>
  create({
    'src/routes/+page.tsx': PAGE,
    'src/components/Cart.tsx': `export function Cart() {
  return <button onClick={() => { ${click} }}>Add</button>
}
`,
    ...files,
  })

/** The file behind each address of the bundles in the code of an island. */
const named = (code: string): string[] =>
  [...code.matchAll(/new URL\("([^"]+)"/g)].flatMap(([, url]) => url ?? [])
const textOf = (dir: string, url = ''): string => readFileSync(join(dir, url), 'utf8')
const codeOf = (dir: string): string => {
  const { islands }: ClientManifest = JSON.parse(textOf(dir, '../server/manifest.json'))
  return textOf(dir, islands['src/components/Cart.tsx'])
}

describe('files that browser code names with new URL(…, import.meta.url)', () => {
  test('are in the build, scripts with what they import', async () => {
    const root = app(
      `new Worker(new URL('../lib/job.ts', import.meta.url), { type: 'module' })
      new Worker(new URL(\`../lib/job.ts\`, import.meta.url))
      fetch(new URL('../lib/data.bin?v=1#part', import.meta.url))
      fetch(new URL('/api/x', import.meta.url))`,
      {
        'src/lib/job.ts': `import { twice } from './twice.ts'
const self_: string = import.meta.url
onmessage = async (event: MessageEvent<number>) => {
  const { LATER } = await import('./later.ts')
  postMessage([twice(event.data), LATER, self_, import.meta.env.FYRQO_PUBLIC_NAME])
  new Worker(new URL('./second.ts', import.meta.url))
}`,
        'src/lib/twice.ts': `export const twice = (n: number): string => 'twice ' + n * 2`,
        'src/lib/later.ts': `export const LATER = 'loaded later'`,
        'src/lib/second.ts': `postMessage('from the second')`,
        'src/lib/data.bin': 'bytes',
      },
    )
    const { clientDir } = await buildApp(root, { FYRQO_PUBLIC_NAME: 'the name' })
    const [module, classic, data, api, ...others] = named(codeOf(clientDir))
    expect(others).toEqual([])
    expect(api).toBe('/api/x')
    expect(data).toMatch(/^\/_fyrqo\/a-\w+\.bin\?v=1#part$/)
    expect(textOf(clientDir, data?.replace(/\?.*/, ''))).toBe('bytes')
    for (const url of [module, classic]) {
      expect(url).toMatch(/^\/_fyrqo\/job-\w+\.js$/)
      const code = textOf(clientDir, url)
      for (const text of ['twice ', 'loaded later', 'the name']) expect(code).toContain(text)
      const [second] = named(code)
      expect(textOf(clientDir, second)).toContain('from the second')
    }
    // Only a module knows its own address by `import.meta`.
    expect(textOf(clientDir, module)).toContain('import.meta.url')
    expect(textOf(clientDir, classic)).not.toContain('import.meta')
  })

  test('of packages too', async () => {
    const root = app('import("engine").then((engine) => engine.start())', {
      'node_modules/engine/package.json': '{"name":"engine","type":"module","main":"index.js"}',
      'node_modules/engine/index.js': `export * from './start.js'`,
      'node_modules/engine/start.js': `export const start = () => fetch(new URL('./engine.wasm', import.meta.url))
export const other = () => new Worker(new URL('./gone.js', import.meta.url))`,
      'node_modules/engine/engine.wasm': 'wasm',
    })
    const { clientDir } = await buildApp(root)
    const dir = join(clientDir, '_fyrqo')
    const wasm = readdirSync(dir).filter((file) => file.endsWith('.wasm'))
    expect(wasm.map((file) => textOf(dir, file))).toEqual(['wasm'])
    const chunks = readdirSync(dir).filter((file) => file.startsWith('c-'))
    expect(chunks.map((file) => textOf(dir, file)).join('\n')).toContain(`"/_fyrqo/${wasm[0]}"`)
    // The dev server builds again and again: it knows by now which module of the package names a file.
    const bundle = spyOn(Bun, 'build')
    try {
      await buildApp(root)
      const ofApp = bundle.mock.calls.filter(
        ([{ target, entrypoints }]) =>
          target === 'browser' && entrypoints.some((file) => String(file).endsWith('Cart.tsx')),
      )
      expect(ofApp).toHaveLength(1)
    } finally {
      bundle.mockRestore()
    }
  })

  test('are not published when only the server reads them', async () => {
    const root = create({
      'src/routes/+page.tsx': `import { signal } from 'fyrqo'
export const loader = async () => ({
  text: await Bun.file(new URL('./plan.txt', import.meta.url)).text(),
  job: () => new Worker(new URL('./job.ts', import.meta.url)),
})
export default function Home() {
  const n = signal(0)
  return <button onClick={() => n.value++}>{n.value}</button>
}
`,
      'src/routes/plan.txt': 'the plan',
      'src/routes/job.ts': `import { Database } from 'bun:sqlite'\nnew Database()`,
    })
    const { clientDir } = await buildApp(root)
    const files = readdirSync(join(clientDir, '_fyrqo'))
    expect(files.filter((file) => /\.txt$|^job-/.test(file))).toEqual([])
  })

  test('stop the build when they are for the server alone', async () => {
    const named = (path: string, files: Record<string, string>): Promise<string> =>
      buildError(app(`fetch(new URL('${path}', import.meta.url))`, files))
    const text = await named('../server/plan.txt', { 'src/server/plan.txt': 'the plan' })
    expect(text).toContain('✖ src/server/plan.txt is server-only (it is in src/server/)')
    expect(text).toContain('src/components/Cart.tsx\n    → src/server/plan.txt')
    expect(await named('../../.env.local', { '.env.local': 'A=1' })).toContain(
      '✖ .env.local is server-only (a hidden file)',
    )
    expect(
      await named('../lib/job.ts', {
        'src/lib/job.ts': `import '../server/db.ts'`,
        'src/server/db.ts': 'export const db = 1',
      }),
    ).toContain('src/lib/job.ts (new URL(…))\n    → src/server/db.ts')
  })

  test('that are not there leave the code as it is, with a warning', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { clientDir } = await buildApp(app(`fetch(new URL('./gone.bin', import.meta.url))`))
      expect(named(codeOf(clientDir))).toEqual(['./gone.bin'])
      expect(warn.mock.calls.map(([text]) => String(text))).toContain(
        '[fyrqo] src/components/Cart.tsx: new URL(…) names src/components/gone.bin, which is no file. The browser would get a 404.',
      )
    } finally {
      warn.mockRestore()
    }
  })

  test('have an address that leads to them, whatever their name', async () => {
    const root = app(
      `new Worker(new URL('../lib/a%23b größe 50%25.ts', import.meta.url), { type: 'module' })
      fetch(new URL('../lib/ein Bild.bin', import.meta.url))
      fetch(new URL('../lib/no%2Ffile', import.meta.url))`,
      { 'src/lib/a#b größe 50%.ts': `postMessage('done')`, 'src/lib/ein Bild.bin': 'bytes' },
    )
    const { clientDir } = await buildApp(root)
    const [script = '', data, none] = named(codeOf(clientDir))
    const { pathname, hash } = new URL(script, 'http://localhost')
    expect(hash).toBe('')
    expect(textOf(clientDir, decodeURIComponent(pathname))).toContain('done')
    expect(textOf(clientDir, data)).toBe('bytes')
    expect(none).toBe('../lib/no%2Ffile')
  })

  test('are searched for the values of server variables, of whatever type', async () => {
    const root = app(`fetch(new URL('../lib/deploy.yaml', import.meta.url))`, {
      'src/lib/deploy.yaml': 'key: sk-live-1234567890',
      '.env': 'MAIL_KEY=sk-live-1234567890',
    })
    const error = await buildError(root, { MAIL_KEY: 'sk-live-1234567890' })
    expect(error).toMatch(/The value of MAIL_KEY, .* is in the browser build: _fyrqo\/a-\w+\.yaml/)
  })

  test('are built again in dev when they change', async () => {
    const root = app(`new Worker(new URL('../lib/job.ts', import.meta.url))`, {
      'src/lib/job.ts': `postMessage('first')`,
    })
    const dev = await devServer(root)
    const get = async (path: string): Promise<string> => (await dev.get(path)).text()
    const job = async (): Promise<string> => {
      const [, url = ''] = /"(\/_fyrqo\/[^"]*Cart-[^"]+\.js)"/.exec(await get('/')) ?? []
      const [address = ''] = named(await get(url))
      return get(address)
    }
    try {
      expect(await job()).toContain('first')
      await dev.edit('src/lib/job.ts', `postMessage('second')`)
      expect(await job()).toContain('second')
      // An edit on the server alone keeps the browser's files.
      await dev.edit('src/routes/+page.tsx', `${PAGE}export const title = 'x'\n`)
      expect(await job()).toContain('second')
    } finally {
      await dev.stop()
    }
  }, 15_000)
})

test('a stylesheet that two islands import leaves no empty script', async () => {
  const island = (name: string) => `import './box.css'
export const ${name} = () => <button class="box" onClick={() => console.log('${name}')}>${name}</button>
`
  const root = create({
    'src/routes/+page.tsx': `import { A } from '../components/A.tsx'
import { B } from '../components/B.tsx'
export default () => <><A /><B /></>
`,
    'src/components/A.tsx': island('A'),
    'src/components/B.tsx': island('B'),
    'src/components/box.css': '.box { color: red }',
  })
  const { clientDir, sizes } = await buildApp(root)
  const scripts = [...new Bun.Glob('**/*.js').scanSync(clientDir)]
  expect(scripts.filter((file) => !textOf(clientDir, file))).toEqual([])
  expect(sizes.map(({ file }) => file.replace(/^\//, '')).sort()).toEqual(scripts.sort())
})
