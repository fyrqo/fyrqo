import { afterAll, describe, expect, spyOn, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { type BuildResult, build } from '../../src/cli/build.ts'
import { loadConfig } from '../../src/cli/config.ts'
import { prerenderPages } from '../../src/cli/prerender.ts'
import { buildApp, projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

const PREFS = `import { preference } from 'fyrqo/store'
export const textSize = preference('textSize', { values: ['normal', 'large'], default: 'normal' })
`
const ISLAND = `import { textSize } from '../prefs.ts'
export function Size() {
  return <button onClick={() => (textSize.value = 'large')}>{textSize.value}</button>
}
`
const PAGE = `import { Size } from '../components/Size.tsx'
export const prerender = true
export default function Home() {
  return <Size />
}
`

/** Every file under `dir` with one of the extensions, as one text. */
function text(dir: string, ...extensions: string[]): string {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((f) => extensions.some((e) => f.endsWith(e)))
    .map((f) => readFileSync(join(dir, f), 'utf8'))
    .join('\n')
}

/** Builds the app and writes its prerendered pages, as `fyrqo build` does. */
async function built(root: string): Promise<BuildResult> {
  const result = await buildApp(root)
  await prerenderPages(result.serverEntry, result.clientDir, () => {})
  return result
}

describe('where reader preferences are kept in the browser', () => {
  test('the defaults, and each one set in the config', async () => {
    expect((await loadConfig(create({}))).preferences).toEqual({
      cookie: 'fyrqo-prefs',
      maxAge: 31_536_000,
      storageKey: 'fyrqo-prefs',
      guardTimeout: 300,
    })
    const root = create({
      'fyrqo.config.ts':
        "export default { preferences: { storageKey: 'shop:prefs', guardTimeout: 50 } }",
    })
    expect((await loadConfig(root)).preferences).toMatchObject({
      cookie: 'fyrqo-prefs',
      storageKey: 'shop:prefs',
      guardTimeout: 50,
    })
  })

  test('`preferences.storageKey` is the key both the head script and `preference()` use', async () => {
    const app = (config: string): string =>
      create({
        'fyrqo.config.ts': config,
        'src/prefs.ts': PREFS,
        'src/components/Size.tsx': ISLAND,
        'src/routes/+page.tsx': PAGE,
      })
    // The minifier may spell the same max age as 31536000 or 31536e3.
    const settings = (dir: string): unknown => {
      const tuple = text(dir, '.js').match(/\["fyrqo-prefs",[\d.e+]+,"[^"]+"\]/)?.[0]
      return tuple && JSON.parse(tuple)
    }
    const named = await built(app("export default { preferences: { storageKey: 'shop:prefs' } }"))
    // The prerendered page reads it before the first paint, and the island's `preference()` is given the same key.
    expect(text(named.clientDir, '.html')).toContain('localStorage.getItem("shop:prefs")')
    expect(text(named.clientDir, '.html')).not.toContain('localStorage.getItem("fyrqo-prefs")')
    expect(settings(named.clientDir)).toEqual(['fyrqo-prefs', 31536000, 'shop:prefs'])

    const plain = await built(app('export default {}'))
    expect(text(plain.clientDir, '.html')).toContain('localStorage.getItem("fyrqo-prefs")')
    expect(settings(plain.clientDir)).toEqual(['fyrqo-prefs', 31536000, 'fyrqo-prefs'])
  }, 60_000)

  test('`preferences.guardTimeout` is how long a prerendered page waits for its locale', async () => {
    const app = (preferences: string): string =>
      create({
        'fyrqo.config.ts': `export default { i18n: { source: 'en', locales: ['en', 'es'], routing: 'query' }${preferences} }`,
        'src/routes/+page.tsx':
          'export const prerender = true\nexport default function Home() {\n  return <p>Hello</p>\n}\n',
      })
    const hidden = (html: string): string | undefined =>
      /setTimeout\(\(\)=>d\.style\.visibility="",(\d+)\)/.exec(html)?.[1]
    const set = await built(app(', preferences: { guardTimeout: 50 }'))
    expect(hidden(text(set.clientDir, '.html'))).toBe('50')
    const plain = await built(app(''))
    expect(hidden(text(plain.clientDir, '.html'))).toBe('300')
  }, 60_000)
})

describe('a preference, and a store that reflects, which only an event handler uses', () => {
  const app = (prefs = PREFS): string =>
    create({
      'src/prefs.ts': prefs,
      'src/look.ts': `import { signal } from 'fyrqo'
import { defineStore } from 'fyrqo/store'
export const look = defineStore('look', () => ({ wide: signal(false) }), {
  persist: { reflect: { wide: { attribute: 'data-wide' } } },
})
`,
      'src/components/Size.tsx': `import { useStore } from 'fyrqo/store'
import { look } from '../look.ts'
import { textSize } from '../prefs.ts'
export function Size() {
  return <button onClick={() => {
    textSize.value = 'large'
    useStore(look).wide.value = true
  }}>Aa</button>
}
`,
      'src/routes/+page.tsx': PAGE,
      'src/routes/live/+page.tsx': PAGE.replace('export const prerender = true\n', '').replace(
        '../components',
        '../../components',
      ),
    })

  test('are on `<html>` of each page from its first byte', async () => {
    const { clientDir, serverEntry } = await built(app())
    const html = text(clientDir, '.html')
    expect(html).toContain('data-text-size')
    expect(html).toContain('data-wide')
    const entry: { default: { fetch(request: Request): Promise<Response> } } = await import(
      serverEntry
    )
    const headers = { cookie: 'fyrqo-prefs=textSize%3Dlarge' }
    const page = await entry.default.fetch(new Request('http://localhost/live', { headers }))
    const live = await page.text()
    expect(live).toContain(' data-text-size="large">')
    expect(live).toContain('data-wide')
  }, 60_000)

  test('are there in development too, also after an edit of server code alone', async () => {
    const config = await loadConfig(app(), 'dev')
    const options = { dev: true, devClient: '', env: {} }
    const dir = (n: number): string => join(config.workDir, 'dev', String(n))
    const first = await build(config, { ...options, outDir: dir(1) })
    const { browser, clientDir, clientInputs: inputs } = first
    if (!browser) throw new Error('Missing browser build')
    const reuse = { browser, dir: clientDir, inputs }
    const next = await build(config, { ...options, outDir: dir(2), reuse })
    expect(next.browser).toBe(browser)
    for (const { devStyles } of [first, next]) {
      const given = JSON.stringify([devStyles?.options, devStyles?.manifest])
      expect(given).toContain('data-text-size')
      expect(given).toContain('data-wide')
    }
  }, 60_000)

  test('one that needs a browser as it loads is named, and the build goes on', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { clientDir } = await built(
        app(`${PREFS}export const call = new RTCPeerConnection()\n`),
      )
      const html = text(clientDir, '.html')
      expect(html).toContain('data-wide')
      const said = warn.mock.calls.flat().filter((m) => String(m).includes('src/prefs.ts'))
      expect(said).toHaveLength(1)
      expect(said[0]).toContain('RTCPeerConnection is not defined')
      expect(said[0]).toContain('Move the declaration into a module of its own')
    } finally {
      warn.mockRestore()
    }
  }, 60_000)
})
