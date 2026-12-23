import { describe, expect, test } from 'bun:test'
import { cleanJsxText, decodeEntities } from '../../src/compiler/html.ts'
import { CompileError, compile } from '../../src/compiler/index.ts'

const dom = (src: string) => compile(src, 'x.tsx', { mode: 'dom', id: 'src/x.tsx' })
const ssr = (src: string) => compile(src, 'x.tsx', { mode: 'ssr', id: 'src/x.tsx' })

describe('text handling', () => {
  test('normalizes JSX whitespace like TypeScript', () => {
    expect(cleanJsxText('\n  hello\n  world  \n')).toBe('hello world')
    expect(cleanJsxText(' a ')).toBe(' a ')
    expect(cleanJsxText('\n   \n')).toBe('')
  })

  test('lazy DOM and SSR bodies preserve generated string data across script boundaries', () => {
    const src =
      'export const A = p => <textarea {...p}><Label name="&lt;/ScRiPt&gt;&lt;!--&#8232;&#8233;&quot;" />{p.x}</textarea>'
    for (const { code } of [dom(src), ssr(src)]) {
      expect(code).not.toMatch(/<\/script|<!--|[\u2028\u2029]/i)
      expect(code).toContain(String.raw`name: "\u003c/ScRiPt>\u003c!--\u2028\u2029\""`)
      expect(() => new Bun.Transpiler({ loader: 'js' }).transformSync(code)).not.toThrow()
    }
  })

  test('decodes entities', () => {
    expect(decodeEntities('&amp; &lt; &#65; &#x42; &copy; &unknown;')).toBe('& < A B © &unknown;')
  })
})

describe('dom mode', () => {
  test('leaves files without JSX untouched', () => {
    const src = 'export const x: number = 1\n'
    expect(dom(src)).toEqual({ code: src, islands: [] })
  })

  test('wraps reactive object literals in parentheses', () => {
    const { code } = dom(
      'export const A = (p) => <div class={{ on: p.on, big: true }} style={{ color: p.c }} />',
    )
    expect(code).toContain('_$attr(_el$0, "class", () => ({ on: p.on, big: true }))')
    expect(code).toContain('_$style(_el$0, () => ({ color: p.c }))')
    expect(() => new Bun.Transpiler({ loader: 'js' }).transformSync(code)).not.toThrow()
  })

  test('hoists static templates', () => {
    const { code } = dom('export const A = () => <div class="a"><span>hi</span><br /></div>')
    expect(code).toContain('_$template("<div class=\\"a\\"><span>hi</span><br></div>")')
    expect(code).toContain('export const A = () => _tmpl$0()')
  })

  test('binds dynamic children, attributes, properties and events', () => {
    const { code } =
      dom(`export const A = (p) => <label for="x" title={p.t} onClick={p.go} onScroll={p.s}>
      Name: {p.name} <input value={p.v} ref={p.r} /> {p.after}
    </label>`)
    expect(code).toContain('_$template("<label for=\\"x\\">Name: <!> <input> </label>")')
    expect(code).toContain('_$attr(_el$0, "title", () => p.t)')
    expect(code).toContain('_el$0.$$click = p.go')
    expect(code).toContain('_$on(_el$0, "scroll", p.s)')
    expect(code).toContain('_$insert(_el$0, () => p.name, _el$0_0)')
    expect(code).toContain('_$prop(_el$0_1, "value", () => p.v)')
    expect(code).toContain('(p.r)?.(_el$0_1)')
    expect(code).toContain('_$insert(_el$0, () => p.after)')
    expect(code).toContain('_$delegate(["click"])')
  })

  test('attaches touchstart and touchmove to their element, where they can hold back scrolling', () => {
    const { code } = dom(
      'export const A = (p) => <div onTouchStart={p.a} onTouchMove={p.b} onTouchEnd={p.c} />',
    )
    expect(code).toContain('_$on(_el$0, "touchstart", p.a)')
    expect(code).toContain('_$on(_el$0, "touchmove", p.b)')
    expect(code).toContain('_el$0.$$touchend = p.c')
    expect(code).toContain('_$delegate(["touchend"])')
  })

  test("sets a select's value once its options are in", () => {
    const { code } = dom(
      `const f = (p) => <select value={p.v} onChange={p.f}>{p.list.map((o) => <option value={o}>{o}</option>)}</select>`,
    )
    const options = code.indexOf('_$insert(_el$0')
    expect(options).toBeGreaterThan(-1)
    expect(code.indexOf('_$prop(_el$0, "value"')).toBeGreaterThan(options)
  })

  test('inlines literal expressions and drops false attributes', () => {
    const { code } = dom(
      'export const A = () => <input type={"text"} size={3} disabled={true} hidden={false} />',
    )
    expect(code).toContain('<input type=\\"text\\" size=\\"3\\" disabled>')
  })

  test('compiles components with getters for dynamic props', () => {
    const { code } =
      dom(`export const A = (p) => <Card title="t" n={1} v={p.v} fn={() => 1} {...p.rest} client:load>
      <b>x</b>
    </Card>`)
    expect(code).toContain(
      '_$c(Card, _$mergeProps({ title: "t", n: 1, get v() { return p.v }, fn: () => 1 }, p.rest, { get children() { return _tmpl$0() } }))',
    )
    expect(code).not.toContain('client:load')
  })

  test('keeps render-function children as plain functions', () => {
    const { code } = dom('export const A = (p) => <For each={p.items}>{(i) => <li>{i}</li>}</For>')
    expect(code).toContain('children: (i) =>')
    expect(code).not.toContain('children: () => (i)')
  })

  test('fragments become arrays', () => {
    const { code } = dom('export const A = (p) => <><a /> {p.x}</>')
    expect(code).toMatch(/\[_tmpl\$0\(\), " ", \(\) => p\.x\]/)
  })

  test('detects reads nested in expressions but not inside callbacks', () => {
    const { code } = dom(
      'export const A = (p) => <p title={1 + p.n} data-x={x as string}>{a ? p.b : 2}<>y</>{() => p.c}</p>',
    )
    expect(code).toContain('_$attr(_el$0, "title", () => 1 + p.n)')
    expect(code).toContain('_$attr(_el$0, "data-x", x as string)')
    expect(code).toContain('() => a ? p.b : 2')
    expect(code).toContain('_$insert(_el$0, () => p.c)')
  })

  test('svg roots are parsed in the svg namespace', () => {
    const { code } = dom('export const A = () => <path d="M0" />')
    expect(code).toContain('_$template("<path d=\\"M0\\"></path>", true)')
  })

  test('exports islands for the loader', () => {
    const { code, islands } = dom(`import { signal } from 'fyrqo'
      export function Counter() { const n = signal(0); return <b>{n.value}</b> }
      const Hidden = () => <button onClick={() => {}}>x</button>
      export const Plain = () => <i />`)
    expect(islands).toEqual(['Counter', 'Hidden'])
    expect(code).toContain('export { Counter as __fi_Counter, Hidden as __fi_Hidden }')
    expect(code).toContain('export { hydrate as __fh, render as __fr } from "@fyrqo/dom"')
  })

  test('binds inside the template call, so hydration can run the bindings on server nodes', () => {
    const { code } = dom(
      'export const A = (p) => <ul><li>a</li><li onClick={p.go}>{p.x} b</li>{p.rest}</ul>',
    )
    expect(code).toContain('_$template("<ul><li>a</li><li><!> b</li></ul>")')
    // Child nodes are found by `n` (which steps over server regions), never by childNodes.
    expect(code).toContain(
      'export const A = (p) => _tmpl$0((_el$0) => { const _el$0_0 = _$n(_el$0, 1); const _el$0_1 = _$n(_el$0, 1, 0);',
    )
    expect(code).toContain('_el$0_0.$$click = p.go')
    expect(code).toContain('_$insert(_el$0_0, () => p.x, _el$0_1)')
    expect(code).toContain('_$insert(_el$0, () => p.rest) })')
    expect(code).not.toContain('childNodes')
    expect(code).not.toContain('return _el$0')
  })
})

describe('ssr mode', () => {
  test('renders strings with escaping helpers', () => {
    const { code } = ssr(
      'export const A = (p) => <p class="x" title={p.t} onClick={p.go}>Hi {p.name}<br /></p>',
    )
    expect(code).toContain(
      '_$ssr(["<p class=\\"x\\"",">Hi ","<br></p>"], _$ssrAttr("title", p.t), _$hole(() => p.name))',
    )
    expect(code).not.toContain('onClick')
  })

  test('marks dynamic children for hydration, except in raw text elements', () => {
    const { code } = ssr(
      'export const A = (p) => <div>{p.a}<Card />{p.b}<title>{p.t}</title><textarea>{p.v}</textarea></div>',
    )
    expect(code).toContain('_$hole(() => p.a), _$hole(_$c(Card, {})), _$hole(() => p.b)')
    expect(code).toContain('_$esc(() => p.t)')
    expect(code).toContain('_$esc(() => p.v)')
  })

  test('handles innerHTML, spread and self-closing elements', () => {
    const { code } = ssr('export const A = (p) => <div {...p} innerHTML={p.html} />')
    expect(code).toContain(
      '_$ssrTag("div", _$mergeProps(p, { get innerHTML() { return p.html } }))',
    )
  })

  test('wraps island declarations and initializers', () => {
    const { code, islands } = ssr(`import { signal as s } from '@fyrqo/core'
      export function A() { const n = s(0); return <b>{n.value}</b> }
      export const B = () => { 'use island'; return <i /> }
      export default function C() { return <button ref={(e) => e}>c</button> }`)
    expect(islands).toEqual(['A', 'B', 'C'])
    expect(code).toContain('A = _$island("src/x.tsx", "A", A);')
    expect(code).toContain('export const B = _$island("src/x.tsx", "B", () =>')
    expect(code).toContain('C = _$island("src/x.tsx", "C", C);')
  })

  test('file-level use island marks every component', () => {
    expect(
      ssr(`'use island'\nexport const A = () => <i />\nexport function B() { return <b /> }`)
        .islands,
    ).toEqual(['A', 'B'])
  })

  test('passes client directives as props', () => {
    const { code } = ssr('export const A = () => <Counter client:idle />')
    expect(code).toContain('"client:idle": true')
  })
})

test('reports syntax errors', () => {
  expect(() => dom('const a = <div>')).toThrow(CompileError)
})

test('custom events retain their exact names and stay off the server', () => {
  const src = 'export function Panel(p){return <x-panel on:item-Select={p.choose}/>}'
  expect(dom(src).code).toContain('"item-Select", p.choose')
  expect(dom(src).code).toContain('__fi_Panel')
  expect(ssr(src).code).not.toContain('on:item-Select')
})

test('automatic islands include store helpers and typed and anonymous defaults', () => {
  expect(
    ssr(`import {resource as data, persisted, reactive, searchParam, linked} from 'fyrqo/store'
    const Weather=(()=> <p>{data()}</p>) satisfies Component
    function List(){return <p>{persisted()}</p>}
    function Panel(){return <p>{reactive()}</p>}
    function Search(){return <p>{searchParam()}</p>}
    function Box(){return <p>{linked()}</p>}
    export default ()=> <button onClick={()=>0}/>
    `).islands,
  ).toEqual(['Weather', 'List', 'Panel', 'Search', 'Box', 'DefaultIsland'])
  expect(() => ssr('const Widgets={Save:()=> <button onClick={go}/>}')).toThrow('named top-level')
})
test('invalid nesting and async props identify the source line before compilation', () => {
  for (const compile of [dom, ssr]) {
    expect(() => compile('const A=()=>\n<table><tr><td>value</td></tr></table>')).toThrow(
      'x.tsx:2: Wrap <tr>',
    )
    expect(() => compile('const A=()=> <p><div/></p>')).toThrow('Invalid HTML nesting')
    expect(() => compile('const A=async ()=> <Card title={await getTitle()}/>')).toThrow(
      'Move await',
    )
    expect(() => compile('const A=()=> <button onClick={async ()=>await submit()}/>')).not.toThrow()
  }
})
