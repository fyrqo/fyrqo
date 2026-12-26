import { expect, test } from 'bun:test'
import { emitModule, scanModule } from '../../src/compiler/rust/index.ts'
import { OWN, rustName } from '../../src/compiler/rust/names.ts'

const compile = (source: string): string =>
  emitModule(scanModule('/app/src/routes/+page.tsx', 'src/routes/+page.tsx', source), {
    resolve: () => undefined,
  })

const PAGE = `import { Suspense } from 'fyrqo'
export default function Page(props) {
  const size = props.data.size
  return <main><Suspense fallback={<p>{size}</p>}><b>{size}</b></Suspense>{size}</main>
}`

test('a name with letters past ASCII compiles as any other name does', () => {
  const plain = compile(PAGE)
  expect(plain).toContain('let v_size = v_size.clone(); move |r: fyrqo::Render|')
  expect(compile(PAGE.replaceAll('{size}', '{größe}').replace('const size', 'const größe'))).toBe(
    plain.replaceAll('v_size', 'v_größe'),
  )
})

test('a function with such a name can call itself', () => {
  const code = compile(
    'export async function größe(x) { return x > 0 ? await größe(x - 1) : x }\nexport default () => <p />',
  )
  expect(code).toContain('::boxed_f_größe(')
  expect(code).toContain('pub fn boxed_f_größe(')
})

/** Every text of at most `length` of these letters that JavaScript takes as a name. */
function names(length: number): string[] {
  const letters = ['_', '0', 'd', '$', 'x', 'e', 'é', '\u0301', '\u200d']
  let ends = ['']
  const all: string[] = []
  for (let n = 0; n < length; n++) {
    ends = ends.flatMap((name) => letters.map((letter) => name + letter))
    all.push(...ends)
  }
  return all.filter((name) => /^[$_\p{ID_Start}]/u.test(name))
}

test('no two names of an app become one in Rust', () => {
  const all = [...names(5), ...names(3).flatMap((n) => [`${n}_init`, `${n}__body`, `${n}__l_x`])]
  const app = [...new Set(all)]
  for (const own of [undefined, OWN.start, OWN.body, OWN.part]) {
    // Rust compares names in this form.
    const made = app.map((name) => rustName(name, own).normalize('NFC'))
    expect(new Set(made).size).toBe(app.length)
    expect(made.filter((name) => !/^\p{XID_Continue}+$/u.test(name))).toEqual([])
  }
  // What the compiler makes from a name is no name of the app.
  const beside = (own: (typeof OWN)[keyof typeof OWN], more = ''): string[] => {
    const taken = new Set(app.map((name) => rustName(name, own)))
    return app.filter((name) => taken.has(`${rustName(name, own)}${own.text}${more}`))
  }
  expect([beside(OWN.start), beside(OWN.body), beside(OWN.part, 'setup')]).toEqual([[], [], []])
})

test('an ordinary name stays as it is', () => {
  for (const name of ['data', '_data', '_dn', '__d0', 'a_b', 'x1', 'größe', '名前', 'db_init'])
    expect(rustName(name)).toBe(name)
  expect(['$n', '_0', 'a$', 'e\u0301'].map((name) => rustName(name))).toEqual([
    '_0dn',
    '_00',
    'a_0d',
    'e_0x301_',
  ])
})

/** The functions and values of a compiled module, by name. */
const items = (code: string): string[] =>
  [...code.matchAll(/^(?:#\[.*?\] )?(?:pub )?(?:async )?(?:fn|static) ([^\s(:]+)/gm)].map(
    ([, name = '']) => name,
  )

test('names that were one in Rust are apart: what a function holds, and what a module does', () => {
  const code = compile(`import { Show, signal } from 'fyrqo'
import { defineStore } from 'fyrqo/store'
let start = 1
let start_init = [1].map((n) => n)
let $n = 1
let _dn = 2
const $c = 'a'
const _dc = 'b'
const $f = () => $n
const _df = () => _dn
export const $s = defineStore('a', () => ({ get: () => 1, a$: () => 1, a_d: () => 2 }))
export const _ds = defineStore('b', () => ({ get: () => 2 }))
export const t = defineStore('c', () => { const y__setup = () => 1; return { y__setup } })
export const t__l_y = defineStore('d', () => ({ get: () => 2 }))
const minus = ($n, _dn) => $n - _dn
export default function Page() { return <p>{start + start_init[0] + minus($f(), _df())}{$c}{_dc}</p> }`)
  const made = items(code)
  expect(made.length).toBeGreaterThan(20)
  expect(made.filter((name, i) => made.indexOf(name) !== i)).toEqual([])
  expect(code).toContain('sub(&v__0dn.clone(), &v__dn.clone())')
})
