import { expect, test } from 'bun:test'
import { type Script, sameCode } from './same-code.ts'

/** Which files of two builds are the same code. Each file: its address in the old build, in the new one, both texts. */
function same(...files: [old: string, now: string, was: string, is: string][]): string[] {
  const script = (address: string, text: string): Script => ({ address, text })
  const pairs = files.map(([old, now, was, is]) => ({
    old: script(old, was),
    now: script(now, is),
  }))
  const plain = (text: string): string => text.replace(/-[ab]{8}/g, '')
  return [...sameCode(pairs, { old: plain, now: plain })].map((pair) => pair.old.address)
}
const one = (was: string, is: string): boolean => same(['/a.js', '/a.js', was, is]).length === 1

test('other letters for the same variables are the same code', () => {
  expect(one('let a=1,b=2;console.log(a,b)', 'let b=1,a=2;console.log(b,a)')).toBe(true)
  expect(
    one('var f=(a,b)=>{let c=a.x;return{c,b}}', 'var g=(c,a)=>{let b=c.x;return{c:b,b:a}}'),
  ).toBe(true)
  expect(
    one(
      'function a(b){return function c(){return c(b)}}',
      'function b(a){return function b(){return b(a)}}',
    ),
  ).toBe(true)
  expect(one('a:for(;;)for(let b of[])continue a', 'a:for(;;)for(let c of[])continue a')).toBe(true)
  expect(one('class a{b=1}new a', 'class c{b=1}new c')).toBe(true)
})

test('what does something else is not', () => {
  const cases: [string, string][] = [
    ['let a=1,b=2;f(a,b)', 'let a=1,b=2;f(b,a)'],
    ['let a=1;f(a)', 'let a=2;f(a)'],
    ['let a={};f(a.x)', 'let a={};f(a.y)'],
    ['f({a:1})', 'f({b:1})'],
    ['f(window)', 'f(document)'],
    ['let a=1;{let b=2;f(a)}', 'let a=1;{let b=2;f(b)}'],
    ['f(/a/)', 'f(/a/i)'],
    ['f(a=>a?.b)', 'f(a=>a.b)'],
    ['class a{b=1}', 'class a{c=1}'],
    ['let a=1;f(a)', 'let a=1;f(a);f(a)'],
    ['let = 1 1', 'let = 1 2'],
  ]
  for (const [was, is] of cases) expect([was, is, one(was, is)]).toEqual([was, is, false])
})

test('an import is what the other file exports, whatever the bundler calls it', () => {
  const shared = ['/c-aaaaaaaa.js', '/c-bbbbbbbb.js'] as const
  const was = 'let a=1,b=2;export{a as x,b as y}'
  const page = "import{x as a}from'./c-aaaaaaaa.js';f(a)"
  const renamed = 'let b=1,a=2;export{a as x,b as y}'
  const all = (is: string): string[] =>
    same([...shared, was, renamed], ['/page.js', '/page.js', page, is])
  expect(all("import{y as q}from'./c-bbbbbbbb.js';f(q)")).toEqual(['/c-aaaaaaaa.js', '/page.js'])
  // The same letter is the other variable now.
  expect(all("import{x as a}from'./c-bbbbbbbb.js';f(a)")).toEqual(['/c-aaaaaaaa.js'])
})

test('a file taken as a whole, and the exports of a file that is no shared one, keep their names', () => {
  const was = 'let a=1,b=2;export{a as x,b as y}'
  const is = 'let a=1,b=2;export{b as x,a as y}'
  expect(same(['/page.js', '/page.js', was, is])).toEqual([])
  const load = (hash: string): string => `import('./c-${hash}.js').then(a=>a.x)`
  const files = same(
    ['/c-aaaaaaaa.js', '/c-bbbbbbbb.js', was, is],
    ['/page.js', '/page.js', load('aaaaaaaa'), load('bbbbbbbb')],
  )
  expect(files).toEqual(['/c-aaaaaaaa.js'])
})

test('two shared files that import each other are read to the end', () => {
  const file = (other: string, own: string): string =>
    `import{x as ${own}2}from'./c-${other}.js';let ${own}=()=>${own}2;export{${own} as x}`
  const files = same(
    ['/c-aaaaaaaa.js', '/c-bbbbbbbb.js', file('aaaaaaab', 'a'), file('bbbbbbba', 'b')],
    ['/c-aaaaaaab.js', '/c-bbbbbbba.js', file('aaaaaaaa', 'c'), file('bbbbbbbb', 'd')],
  )
  expect(files).toEqual(['/c-aaaaaaaa.js', '/c-aaaaaaab.js'])
})
