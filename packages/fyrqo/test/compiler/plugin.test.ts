import { afterAll, expect, test } from 'bun:test'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fyrqoPlugin } from '../../src/compiler/index.ts'

const dir = join(import.meta.dir, '.plugin')
afterAll(() => rmSync(dir, { recursive: true, force: true }))

test('bun plugin compiles tsx, reports islands and collects css', async () => {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'style.css'), 'b{color:red}')
  writeFileSync(
    join(dir, 'entry.tsx'),
    `import './style.css'
     export const Btn = () => <button onClick={() => {}}>x</button>`,
  )
  const islands: string[] = []
  const css: string[] = []
  const result = await Bun.build({
    entrypoints: [join(dir, 'entry.tsx')],
    external: ['@fyrqo/server/runtime'],
    plugins: [
      fyrqoPlugin({
        mode: 'ssr',
        root: dir,
        onIslands: (_file, id, names) => islands.push(`${id}#${names.join(',')}`),
        onCss: (file) => css.push(file),
      }),
    ],
  })
  expect(result.success).toBe(true)
  const code = (await result.outputs[0]?.text()) ?? ''
  expect(code).toContain('@fyrqo/server/runtime')
  expect(islands).toEqual(['entry.tsx#Btn'])
  expect(css).toEqual([join(dir, 'style.css')])
})

test("the server bundle points the app's own fetch calls at the bounded one", async () => {
  const { readsGlobalFetch } = await import('../../src/compiler/outbound.ts')
  expect(readsGlobalFetch('a.ts', "export const load = () => fetch('https://a.test')")).toBe(true)
  expect(readsGlobalFetch('a.tsx', 'export const P = () => <p>{String(fetch)}</p>')).toBe(true)
  // A `fetch` of its own, a method or a longer name: left alone.
  expect(readsGlobalFetch('a.ts', "import { fetch } from 'undici'\nfetch('x')")).toBe(false)
  expect(readsGlobalFetch('a.ts', 'export async function fetch() {}\nfetch()')).toBe(false)
  expect(readsGlobalFetch('a.ts', 'const { fetch } = globalThis\nfetch()')).toBe(false)
  expect(readsGlobalFetch('a.ts', 'api.fetch(); prefetch(); fetcher()')).toBe(false)

  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'load.ts'), "export const load = () => fetch('https://a.test')\n")
  const build = async (mode: 'ssr' | 'dom', entry: string): Promise<string> => {
    const result = await Bun.build({
      entrypoints: [join(dir, entry)],
      external: ['@fyrqo/server/runtime', '@fyrqo/server/outbound'],
      plugins: [fyrqoPlugin({ mode, root: dir })],
    })
    expect(result.success).toBe(true)
    return (await result.outputs[0]?.text()) ?? ''
  }
  expect(await build('ssr', 'load.ts')).toContain('@fyrqo/server/outbound')
  // The browser's `fetch` is the browser's.
  expect(await build('dom', 'load.ts')).not.toContain('@fyrqo/server/outbound')
})
