/** Each file of an app is a Rust module of its own, whatever its path looks like. */
import { afterAll, expect, test } from 'bun:test'
import { compileRustApp } from '../../src/compiler/rust/index.ts'
import { projects } from '../cli/fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

/** The app's modules by name. */
async function modulesOf(files: Record<string, string>): Promise<Map<string, string>> {
  const root = create(files)
  const { code } = await compileRustApp({ root, srcDir: `${root}/src` })
  const modules = code.split(/^pub mod (?=m_)/m).slice(1)
  const routes = code.slice(code.indexOf('fn routes('))
  const named = new Map(modules.map((m) => [m.slice(0, m.indexOf(' ')), m] as const))
  expect(named.size).toBe(modules.length)
  // What a route renders is a module that is there.
  for (const [, name = ''] of routes.matchAll(/\b(m_\w+)::/g)) expect(named.has(name)).toBe(true)
  return named
}

const page = (text: string) => `export default function P() { return <p>${text}</p> }`

test('files whose paths differ in any character have modules of their own', async () => {
  const folders = [
    '',
    '日本/',
    '中文/',
    'a-b/',
    'a_b/',
    'a/b/',
    'id/',
    '[id]/',
    '[id]/[[n]]/',
    '[id]/n/',
    'id/[...n]/',
    '(id)/other/',
    'id/other/',
  ]
  const files = Object.fromEntries(
    folders.map((folder) => [`src/routes/${folder}+page.tsx`, page(`at ${folder}`)]),
  )
  const app = {
    ...files,
    'src/routes/names/+page.tsx': `import { x } from '../../lib/a-b.ts'
import { x as y } from '../../lib/a_b.ts'
import { x as z } from '../../lib/A_b.tsx'
export default function P() { return <p>{x}{y}{z}</p> }`,
    'src/lib/a-b.ts': "export const x = 'dash'",
    'src/lib/a_b.ts': "export const x = 'line'",
    'src/lib/A_b.tsx': "export const x = 'markup'",
  }
  const modules = await modulesOf(app)
  expect(modules.size).toBe(Object.keys(app).length)
  const texts = [...modules.values()].join('\n')
  for (const folder of folders) expect(texts).toContain(`<p>at ${folder}</p>`)
  // Each import is of the file it names.
  const [, dash, line, markup] =
    /hole\(&mut __h, super::(\w+)::.*?, super::(\w+)::.*?, super::(\w+)::/.exec(texts) ?? []
  expect(
    [dash, line, markup].map((m) => /str\("(\w+)"\)/.exec(modules.get(m ?? '') ?? '')?.[1]),
  ).toEqual(['dash', 'line', 'markup'])
  // Another build of the same files, written in another order, gives the same names.
  const again = await modulesOf(Object.fromEntries(Object.entries(app).reverse()))
  expect([...again.keys()].sort()).toEqual([...modules.keys()].sort())
})

test('a module is named by the path alone where no other path reads like it', async () => {
  const modules = await modulesOf({
    'src/routes/blog/[slug]/+page.tsx': page('post'),
    'src/routes/日本/+page.tsx': page('japan'),
    'src/jobs/send-email.ts':
      "import { job } from 'fyrqo/server'\nexport default job({ run() { return 1 } })",
  })
  expect([...modules.keys()].sort()).toEqual([
    'm_src_jobs_send_email',
    'm_src_routes_blog_slug_page',
    'm_src_routes_page',
  ])
})
