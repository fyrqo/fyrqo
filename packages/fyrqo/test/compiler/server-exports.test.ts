import { describe, expect, test } from 'bun:test'
import { parseSync } from 'oxc-parser'
import { compile } from '../../src/compiler/index.ts'
import { stripServerExports } from '../../src/compiler/server-exports.ts'

const strip = (code: string): string =>
  stripServerExports(code, parseSync('x.tsx', code, { lang: 'tsx' }).program)
const squash = (code: string): string => code.replace(/\s+/g, ' ').trim()

describe('server exports in the client build', () => {
  test('removes loader/action/head and everything only they use', () => {
    const out = strip(`
import './styles.css'
import { db } from './db.ts'
import { format, slug } from './util.ts'
import { signal } from 'fyrqo'
const query = () => db.posts()
function helper(a) { return query() + a }
const shared = 1
export const loader = () => ({ posts: helper(shared) })
export async function action() { return db.save() }
export const head = { title: 'x' }
export const prerender = true, ssr = true
export function Like() { const n = signal(shared); return format(n) }
export default function Page() { return null }
`)
    expect(out).toContain("import './styles.css'")
    expect(out).toContain("import { format, slug } from './util.ts'")
    expect(out).toContain("import { signal } from 'fyrqo'")
    expect(out).toContain('const shared = 1')
    expect(out).toContain('export function Like')
    expect(out).toContain('export default function Page')
    for (const gone of ['db', 'query', 'helper', 'loader', 'action', 'head', 'prerender'])
      expect(out).not.toMatch(new RegExp(`\\b${gone}\\b`))
  })

  test('the API reference page reads `docs` at build time: no client build has it', () => {
    const out = strip(
      "const about = 'Billing'\nexport const docs = { group: about, status: 'beta' }\nexport default function L(p) { return p.children }",
    )
    expect(out).not.toContain('docs')
    expect(out).not.toContain('Billing')
    expect(out).toContain('export default function L')
  })

  test('export lists, recursion and files without server exports', () => {
    expect(squash(strip('function loader() {}\nfunction Page() {}\nexport { loader, Page }'))).toBe(
      'function Page() {} export { Page }',
    )
    expect(squash(strip('function loader() {}\nexport { loader }'))).toBe('')
    // A self-recursive helper used only by the loader goes too.
    expect(
      squash(strip('function walk(n) { return walk(n) }\nexport const loader = () => walk(1)')),
    ).toBe('')
    const plain = 'import { x } from "y"\nexport const A = x'
    expect(strip(plain)).toBe(plain)
  })

  test("a `search` schema is the server's: it goes, and the schema builder with it", () => {
    const out = strip(`
import { s } from 'fyrqo/openapi'
import { signal } from 'fyrqo'
export const search = s.object({ q: s.string().optional() })
export default function Page(props) { const n = signal(0); return props.search.q + n.value }
`)
    expect(out).not.toContain('fyrqo/openapi')
    expect(out).not.toContain('s.object')
    // The page still reads the parsed value from its props.
    expect(out).toContain('props.search.q')
  })

  test('only route modules are stripped, only in the client build', () => {
    const src =
      "import { db } from './db.ts'\nexport const loader = () => db\nexport default function Page() { return <p /> }"
    expect(compile(src, '/app/src/routes/+page.tsx', { mode: 'dom' }).code).not.toContain('db')
    expect(compile(src, '/app/src/routes/+page.tsx', { mode: 'ssr' }).code).toContain('loader')
    expect(compile(src, '/app/src/lib/page.tsx', { mode: 'dom' }).code).toContain('loader')
  })
})

describe('client-only pages (ssr = false)', () => {
  const page =
    'export const ssr = false\nexport default function Chart(props) { return <canvas /> }'

  test('the default export becomes an island', () => {
    const ssr = compile(page, '/app/src/routes/chart/+page.tsx', { mode: 'ssr', id: 'r' })
    expect(ssr.islands).toEqual(['Chart'])
    expect(ssr.code).toContain('Chart = _$island("r", "Chart", Chart)')
    const dom = compile(page, '/app/src/routes/chart/+page.tsx', { mode: 'dom' })
    expect(dom.code).toContain('Chart as __fi_Chart')
    expect(dom.code).not.toContain('ssr')
  })

  test('needs a named function; ssr = true or other files are untouched', () => {
    expect(() =>
      compile('export const ssr = false\nexport default () => <p />', '/r/+page.tsx', {
        mode: 'ssr',
      }),
    ).toThrow('named default export')
    expect(compile(page.replace('false', 'true'), '/r/+page.tsx', { mode: 'ssr' }).islands).toEqual(
      [],
    )
    expect(compile(page, '/r/chart.tsx', { mode: 'ssr' }).islands).toEqual([])
  })
})
