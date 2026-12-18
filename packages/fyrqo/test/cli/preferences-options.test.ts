import { afterAll, describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BuildResult } from '../../src/cli/build.ts'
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
