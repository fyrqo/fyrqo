import { afterEach, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { compileRustApp } from '../../src/compiler/rust/index.ts'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** What the build says of an app with these files in `src`: its mistake, or `built`. */
async function build(files: Record<string, string>, beside: boolean): Promise<string> {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-browser-'))
  roots.push(root)
  for (const [path, source] of Object.entries(files)) {
    const file = join(root, 'src', path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, source)
  }
  try {
    await compileRustApp({ root, srcDir: join(root, 'src'), beside })
    return 'built'
  } catch (error) {
    return String(error instanceof Error ? error.message : error)
  }
}

const MAP = `export function mountMap() { if (!document.querySelector('#map')) return; draw() }
function draw() { document.title = 'Map' }
export const show = async (id: string) => { again(id); return window.innerWidth }
const again = (id: string) => mountMap()
export const label = (id: string) => 'Map ' + id
export const both = (id: string) => (id ? both('') : again(id))`
const page = (body: string, before = '') =>
  `'use island'\nimport { onMount } from 'fyrqo'\nimport { both, label, mountMap, show } from '../map.ts'\n${before}\nexport function Map() { ${body}; return <p>{label('a')}</p> }\nexport default function Page() { return <Map /> }`

test.each([true, false])(
  'what only the browser calls stops no build (JavaScript beside: %p)',
  async (beside) => {
    for (const body of [
      'onMount(mountMap)',
      'onMount(() => mountMap())',
      "onMount(() => { void show('a'); both('b') })",
    ])
      expect([
        body,
        await build({ 'map.ts': MAP, 'routes/+page.tsx': page(body) }, beside),
      ]).toEqual([body, 'built'])
  },
)

test.each([true, false])(
  'what the server calls is a mistake (JavaScript beside: %p)',
  async (beside) => {
    const loader = (body: string) => ({
      'map.ts': MAP,
      'routes/+page.tsx': `import { both, label, mountMap, show } from '../map.ts'\nexport const loader = async () => { ${body}; return { a: label('a') } }\nexport default function Page() { return <p>1</p> }`,
    })
    expect(await build(loader(''), beside)).toBe('built')
    for (const body of ['mountMap()', "await show('a')", "both('b')"])
      expect([body, await build(loader(body), beside)]).toEqual([
        body,
        expect.stringContaining("doesn't exist on the server"),
      ])
  },
)
