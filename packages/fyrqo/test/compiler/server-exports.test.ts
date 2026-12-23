import { describe, expect, test } from 'bun:test'
import { parseSync } from 'oxc-parser'
import { compile, findIslands } from '../../src/compiler/index.ts'
import { dropServerBranches } from '../../src/compiler/server-branches.ts'
import {
  ROUTE_EXPORTS,
  SERVER_EXPORTS,
  stripServerExports,
} from '../../src/compiler/server-exports.ts'

const parse = (code: string) => parseSync('x.tsx', code, { lang: 'tsx' }).program
const strip = (code: string): string => stripServerExports(code, parse(code))
/** What the browser build takes of a page file that no other browser module imports. */
const islandsOf = (page: string, live = false): string => {
  const code = dropServerBranches(page, parse(page))
  const program = parse(code)
  const islands = findIslands(program, code).sites.map((i) => i.name)
  return stripServerExports(code, program, { islands, only: true, live, file: '+page.tsx' })
}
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

describe('a page file in the browser build: its islands and what they need', () => {
  const LIKE =
    "import { signal } from 'fyrqo'\nexport function Like() { const n = signal(LIMIT); return <button onClick={() => n.value++}>{n.value}</button> }"

  test('every option of a page and of a layout is left out, however it is exported', () => {
    for (const [name, runs] of Object.entries(ROUTE_EXPORTS)) {
      expect(SERVER_EXPORTS.has(name)).toBe(runs === 'server')
      if (runs === 'browser') continue
      for (const written of [
        `export const ${name} = secret()`,
        `export function ${name}() { return secret() }`,
        `const own = secret()\nexport { own as ${name} }`,
        `const own = secret()\nexport { own as '${name}' }`,
        `export const { ${name} } = { ${name}: secret() }`,
        `export const LIMIT = 3, ${name} = secret()`,
      ]) {
        const code = `import { secret } from './secret.ts'\n${written}\n${written.includes('LIMIT') ? '' : 'const LIMIT = 3\n'}${LIKE}`
        for (const out of [strip(code), islandsOf(code)]) {
          expect(out).not.toContain('secret')
          expect(out).toContain('LIMIT = 3')
          expect(out).toContain('function Like')
        }
      }
    }
  })

  test('the markup of the page, its other exports, its types and its comments stay on the server', () => {
    const out = islandsOf(`
// The key is rotated monthly.
import type { Row } from './db.ts'
import { Chart } from './Chart.tsx'
import { rows } from './rows.ts'
const LIMIT = 3 // three likes
/** Shown to signed-in readers. */
export const TITLE = 'Prices', TAX = 0.2
type Shown = Row[]
export * from './other.ts'
export { Chart }
${LIKE}
export default function Page() { return <main title={TITLE}><Chart rows={rows as Shown} /><Like /></main> }
`)
    expect(squash(out)).toBe(squash(`const LIMIT = 3 ${LIKE}`))
  })

  test('nested scopes are read: another thing of the same name is not what the island uses', () => {
    const out = islandsOf(`
import { token } from './token.ts'
import { title, rows, Table, key, label, row } from './db.ts'
import { ns, inner as shown } from './ui.ts'
const open = title(token), limit = rows, inner = rows
enum Level { key = 1 }
const LIMIT = 3
export const loader = () => [open, limit, Table, key, label, row, Level]
import { signal } from 'fyrqo'
export function Like(props: { rows: typeof rows; row: Table }) {
  const token = signal(LIMIT)
  const { label, ...limit } = props.rows
  const show = (key: string) => { for (const row of props.rows) if (row.open === key) return row.Table }
  return <title label={label} onClick={() => show(limit.x)}><ns.Item key={token.value} />{shown}</title>
}
`)
    for (const gone of ['token.ts', 'db.ts', 'open = ', 'enum Level'])
      expect(out).not.toContain(gone)
    expect(out).toContain("import { ns, inner as shown } from './ui.ts'")
    expect(out).toContain('const LIMIT = 3')
  })

  test("a parameter's default value does not see the variables of the function's body", () => {
    const out = islandsOf(`
const LIMIT = 3, step = 1
import { signal } from 'fyrqo'
export function Like({ max = LIMIT } = {}) {
  var LIMIT = signal(max)
  { var step = 2 }
  return <button onClick={() => (LIMIT.value += step)}>{LIMIT.value}</button>
}
`)
    expect(out).toContain('const LIMIT = 3')
    expect(out).not.toContain('step = 1')
  })

  test('what an island uses stays, whatever declares it', () => {
    const out = islandsOf(`
import def, * as all from './a.ts'
import { b as renamed } from './b.ts'
enum Level { low = 1, high = 2 }
class Counter { total = Level.low }
const { max = renamed, ...others } = def
let left = max, unused = 1
function step() { return new Counter().total }
const label = \`\${step()} of \${left}\`
import { signal } from 'fyrqo'
const Row = () => <b>{others.x}</b>
export const Like = () => { const n = signal(0); return <button onClick={() => n.value++}>{label}<Row />{n.value}</button> }
`)
    for (const stays of [
      "from './a.ts'",
      "from './b.ts'",
      'enum Level',
      'class Counter',
      'max = renamed',
      'let left = max',
      'function step',
      'const label',
      'const Row',
    ])
      expect(out).toContain(stays)
    expect(out).not.toContain('unused')
  })

  test('a statement goes along when it changes what an island uses, or is written for the browser', () => {
    const kept = (statement: string): boolean =>
      islandsOf(`
import { configure, format } from './format.ts'
import { afterNavigate, href } from 'fyrqo/navigation'
import { db } from './db.ts'
const LIMIT = 3
const labels = new Map<string, string>()
const options = { labels }
const limits = { max: 1 }
let count = 0
function setup() { labels.set('a', format('b')) }
${statement} // here
import { signal } from 'fyrqo'
export function Like() { const n = signal(count); return <button onClick={() => n.value++}>{labels.get('a')}{format(n.value)}</button> }
`).includes(statement)
    for (const yes of [
      "labels.set('x', 'y')",
      'count = 2',
      'count++',
      "configure({ locale: 'de' })",
      'setup()',
      "if (LIMIT > 2) labels.delete('x')",
      "options.labels.set('x', 'y')",
      "[1, 2].forEach((n) => labels.set('x', String(n)))",
      'Object.assign(labels, { size: 1 })',
      "for (const part of Object.values(options)) part.set('x', 'y')",
      "window.addEventListener('online', () => {})",
      "if (typeof window !== 'undefined') db.open()",
      "document.title = 'x'",
      'globalThis.window?.scrollTo(0, 0)',
      "if (typeof document === 'object') db.open()",
      "typeof window === 'undefined' || db.close()",
      "const size = labels.set('x', 'y').size",
      'afterNavigate(() => db.log())',
      'export const off = afterNavigate(() => db.log())',
      "const media = matchMedia('(width > 60rem)')",
      "await import('./setup.ts')",
      "if (LIMIT > 2) import('./setup.ts')",
    ])
      expect(`${yes}: ${kept(yes)}`).toBe(`${yes}: true`)
    for (const no of [
      "db.exec('PRAGMA journal_mode = WAL')",
      "globalThis.left = 'x'",
      "console.log('started', labels)",
      'if (count > 3) throw new Error()',
      'limits.max = LIMIT',
      "if (typeof window === 'undefined') db.open()",
      "if (typeof window === 'undefined' && LIMIT) db.open()",
      "typeof window === 'undefined' && db.open()",
      "process.on('exit', () => db.close())",
      "db.on('save', (document) => db.log(document.window))",
      "db.log(href('/'))",
      "(await import('./db.ts')).open()",
      'export const width = () => window.innerWidth',
      'export default () => <main onClick={() => document.write(db.name)}><Like /></main>',
      'const Page = db.wrap(labels)\nexport default Page',
      'const own = db.wrap(labels)\nexport { own as head, LIMIT }',
      'const own = db.wrap(labels)\nexport { own as default }',
    ])
      expect(`${no}: ${kept(no)}`).toBe(`${no}: false`)
  })

  test('a branch that only a server takes is not in the browser file', () => {
    const live = (code: string): string => dropServerBranches(code, parse(code))
    for (const [code, left] of [
      [
        "if (typeof window === 'undefined') open()\nelse close()",
        "if (typeof window === 'undefined') {}\nelse close()",
      ],
      [
        "if (typeof document !== 'undefined') close(); else {\n  open()\n}\nnext()",
        "if (typeof document !== 'undefined') close();\n\n\nnext()",
      ],
      ["if (LIMIT && 'undefined' == typeof window) open()", '{}'],
      ["if (!(typeof window !== 'undefined')) { open() }", '{}'],
      [
        "const dir = (typeof window === 'object') ? '' : open()",
        "const dir = (typeof window === 'object') ? '' : undefined",
      ],
      [
        "const all = typeof window === 'undefined' && open(), more = 1",
        "const all = typeof window === 'undefined', more = 1",
      ],
      ["typeof matchMedia === 'function' || open()", "typeof matchMedia === 'function'"],
      ["{ if (ready) { if (typeof window === 'undefined') open() } }", '{ if (ready) { {} } }'],
      ['if (globalThis.window === undefined) open()', '{}'],
      ["if (!('window' in globalThis)) open()", '{}'],
      [
        "export const isServer = typeof window === 'undefined'\nif (isServer) open()",
        "export const isServer = typeof window === 'undefined'\n{}",
      ],
      // The test itself may do something.
      [
        "if (check() && typeof window === 'undefined') open()",
        "if (check() && typeof window === 'undefined') {}",
      ],
    ] as const) {
      expect(live(code)).toBe(left)
      expect(() => parse(left)).not.toThrow()
    }
    for (const stays of [
      "if (typeof window === 'undefined' || LIMIT) open()",
      "if (typeof window === 'undefined') { var db = open() }",
      "const window = {}\nif (typeof window === 'undefined') open()",
      "{ const window = 1; if (typeof window === 'undefined') open() }",
      "if (typeof process === 'undefined') open()",
      // A browser may have no storage.
      "if (typeof indexedDB === 'undefined') open()",
      'if (!globalThis.localStorage) open()',
      "let isServer = typeof window === 'undefined'\nif (isServer) open()",
      'const a = !b, b = !a\nif (a) open(typeof window)',
      "export const Like = () => { if (typeof window === 'undefined') return open() }",
    ])
      expect(live(stays)).toBe(stays)
    // Neither is what only the branch uses, whether another browser module imports the file or not.
    const page = `import { signal } from 'fyrqo'
import { audit } from './audit.ts'
import { track } from './track.ts'
if (typeof document !== 'undefined') track('a')
else audit('b')
export const loader = () => 1
export function Like() { const n = signal(0); return <button onClick={() => n.value++}>{n.value}</button> }
`
    for (const islandsOnly of [true, false]) {
      const { code } = compile(page, '/app/src/routes/+page.tsx', { mode: 'dom', islandsOnly })
      expect(code).toContain("track('a')")
      expect(code).not.toContain('audit')
    }
  })

  test('what a comment says about a translation holds in the browser file as on the server', () => {
    const LOADER = "export const loader = () => ['Save']"
    const like = (text = 'Save'): string =>
      `export function Like() { const n = signal(0); return <button onClick={() => n.value++}>${text}</button> }`
    const translated = (code: string, mode: 'dom' | 'ssr', islandsOnly = false): string => {
      const page = `import { signal } from 'fyrqo'\n${code}\n`
      const i18n = { id: () => 7 }
      const file = '/app/src/routes/+page.tsx'
      const { messages = [] } = compile(page, file, { mode, i18n, islandsOnly })
      return messages.map((m) => [...m.notes, m.context, m.key].join(' ')).join()
    }
    const cases: [string, string][] = [
      [`// The key is rotated.\n${like()}`, ' Save'],
      [`// @i18n-ignore-file\n${LOADER}\n${like()}`, ''],
      [`export const loader = () => {\n  // @i18n-ignore-file\n}\n${like()}`, ''],
      [`${LOADER}\n// @i18n-ignore\n// The key is rotated.\n${like()}`, ''],
      [`${LOADER}\n/* @i18n-ignore */ ${like()}`, ''],
      // This one is about the loader.
      [`// @i18n-ignore\n${LOADER}\n${like()}`, ' Save'],
    ]
    for (const [code, found] of cases)
      for (const [mode, islandsOnly] of [['ssr'], ['dom', true], ['dom', false]] as const)
        expect([code, mode, islandsOnly, translated(code, mode, islandsOnly)]).toEqual([
          code,
          mode,
          islandsOnly,
          found,
        ])
    const cut = islandsOf(`import { signal } from 'fyrqo'\n${cases[3]?.[0]}`)
    expect(cut).toContain('// @i18n-ignore')
    expect(cut).not.toContain('rotated')
  })

  test('a directive for the whole file stays, so both builds find the same islands', () => {
    const page =
      "'use island'\nexport const loader = () => 1\nexport const Shown = () => <b>1</b>\n"
    expect(squash(islandsOf(page))).toBe("'use island' export const Shown = () => <b>1</b>")
  })

  test('an island that uses a server export is an error that names both', () => {
    const page = `import { signal } from 'fyrqo'
export const search = { q: 'text' }
export function Find() { const q = signal(search.q); return <input onInput={() => q.value} /> }
`
    expect(() => islandsOf(page)).toThrow('+page.tsx:2: an island uses `search`')
    // Its own `search` is another one.
    expect(islandsOf(page.replace('Find()', 'Find({ search })'))).not.toContain("q: 'text'")
  })

  test('so is one between a statement of the browser and an option: it names what to change', () => {
    const page = (code: string): string => `import { signal } from 'fyrqo'
const labels = new Map([['q', 'Search']])
const first = () => search.q
export const search = { q: 'text' }
${code}
export function Find() { const q = signal(''); return <input name={labels.get('q')} onInput={() => q.value} /> }
`
    for (const code of ["labels.set('q', search.q)", "labels.set('q', first())"])
      expect(() => islandsOf(page(code))).toThrow(
        "+page.tsx:5: this runs in the browser too and uses `search`, which runs on the server and is not in the browser build. Put what both need in a constant of its own. If it is for the server only, write `if (typeof window === 'undefined') { … }` around it.",
      )
    expect(() => islandsOf(page('document.title = search.q'))).toThrow(
      '+page.tsx:5: this runs in the browser too',
    )
    // The browser would miss the change, and has no `head` to make it.
    expect(() =>
      islandsOf(page("export const head = { title: labels.set('q', 'Find').size }")),
    ).toThrow(
      '+page.tsx:5: `head` changes `labels`, which the browser build uses too, and `head` is not in it. Make that change in a statement of its own.',
    )
    for (const reads of ["{ title: labels.get('q') }", '() => labels.clear()', 'title(labels)'])
      expect(islandsOf(page(`export const head = ${reads}`))).not.toContain('head')
  })

  test('with `live` every line stays where it was', () => {
    const page = `import { db } from './db.ts'
export const loader = () =>
  db.all()

const a = 1,
  LIMIT = 3,
  b = 2
${LIKE}
`
    const line = (code: string, needle: string): number =>
      code.split('\n').findIndex((l) => l.includes(needle))
    const out = islandsOf(page, true)
    expect(out).not.toContain('db')
    for (const needle of ['LIMIT = 3', 'function Like'])
      expect(line(out, needle)).toBe(line(page, needle))
  })

  test('a file other browser modules import, and any file without the option, keeps the rest', () => {
    const page =
      "import { theme } from './theme.ts'\ntheme.start()\nexport const TITLE = 'Prices'\nexport const loader = () => TITLE\nexport default function Page() { return <h1>{TITLE}</h1> }"
    const id = '/app/src/routes/+page.tsx'
    const all = compile(page, id, { mode: 'dom' }).code
    for (const stays of ['theme.start()', 'TITLE', 'function Page']) expect(all).toContain(stays)
    expect(all).not.toContain('loader')
    expect(compile(page, id, { mode: 'dom', islandsOnly: true }).code.trim()).toBe('')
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
