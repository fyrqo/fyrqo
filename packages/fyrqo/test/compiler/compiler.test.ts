import { describe, expect, test } from 'bun:test'
import { decodeEntities } from '#config/entities'
import { cleanJsxText, MATHML_ELEMENTS, SVG_ELEMENTS } from '../../src/compiler/html.ts'
import { CompileError, compile } from '../../src/compiler/index.ts'
import { escapeHtml, part } from '../../src/server/runtime.ts'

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

  test('has no tag in the value of a fixed attribute', () => {
    const { code } = dom(
      `export const A = (p) => <a title="<b><!></b>" data-x={'<i>'}>All {p.n}</a>`,
    )
    expect(code).toContain(
      '_$template("<a title=\\"&lt;b>&lt;!>&lt;/b>\\" data-x=\\"&lt;i>\\">All <!></a>")',
    )
  })

  test('binds dynamic children, attributes, properties and events', () => {
    const { code } =
      dom(`export const A = (p) => <label for="x" title={p.t} onClick={p.go} onScroll={p.s}>
      Name: {p.name} <input value={p.v} ref={p.r} /> {p.after}
    </label>`)
    expect(code).toContain('_$template("<label for=\\"x\\">Name: <!> <input> <!></label>")')
    expect(code).toContain('_$attr(_el$0, "title", () => p.t)')
    expect(code).toContain('_el$0.$$click = p.go')
    expect(code).toContain('_$on(_el$0, "scroll", p.s)')
    expect(code).toContain('_$insert(_el$0, () => p.name, _el$0_0)')
    expect(code).toContain('_$prop(_el$0_1, "value", () => p.v)')
    expect(code).toContain('(p.r)?.(_el$0_1)')
    expect(code).toContain('_$insert(_el$0, () => p.after) })')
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

  test('loads the care for form fields only where there are any, or a handler of their events', () => {
    const called = (source: string) => dom(source).code.includes('_$fields();')
    for (const field of ['<input />', '<textarea />', '<select />', '<p><input name="q" /></p>'])
      expect(called(`export const A = () => ${field}`)).toBe(true)
    for (const event of ['onInput', 'onChange', 'on:input'])
      expect(called(`export const A = (p) => <form ${event}={p.f}>{p.children}</form>`)).toBe(true)
    expect(called('export const A = (p) => <button onClick={p.f}>input {p.n}</button>')).toBe(false)
  })

  test("sets a select's value once its options are in", () => {
    const { code } = dom(
      `const f = (p) => <select value={p.v} onChange={p.f}>{p.list.map((o) => <option value={o}>{o}</option>)}</select>`,
    )
    const options = code.indexOf('_$insert(_el$0')
    expect(options).toBeGreaterThan(-1)
    expect(code.indexOf('_$select(_el$0, () => p.v)')).toBeGreaterThan(options)
  })

  test('inlines literal expressions and drops false attributes', () => {
    const { code } = dom(
      'export const A = () => <input type={"text"} size={3} disabled={true} hidden={false} />',
    )
    expect(code).toContain('<input type=\\"text\\" size=\\"3\\" disabled>')
  })

  test('`value` is an attribute where the property would refuse what is no number', () => {
    const made = (jsx: string) => dom(`export const A = (p) => ${jsx}`).code
    for (const tag of ['progress', 'meter', 'li', 'button', 'option', 'data'])
      expect(made(`<${tag} value={p.v} />`)).toContain('_$attr(_el$0, "value", () => p.v)')
    for (const tag of ['input', 'x-field'])
      expect(made(`<${tag} value={p.v} />`)).toContain('_$prop(_el$0, "value", () => p.v)')
    expect(made('<li value={3} />')).toContain('<li value=\\"3\\">')
  })

  test('compiles components with getters for dynamic props', () => {
    const { code } =
      dom(`export const A = (p) => <Card title="t" n={1} v={p.v} fn={() => 1} {...p.rest} client:load>
      <b>x</b>
    </Card>`)
    expect(code).toContain(
      '_$c(Card, _$liveProps({ title: "t", n: 1, get v() { return p.v }, fn: () => 1 }, () => p.rest, { get children() { return _tmpl$0() } }))',
    )
    expect(code).not.toContain('client:load')
  })

  test('a spread that reads something is read again in the browser; a variable is merged once', () => {
    const made = (jsx: string) => dom(`export const A = (p) => ${jsx}`).code
    expect(made('<Card {...f.value} />')).toContain('_$c(Card, _$liveProps(() => f.value))')
    expect(made('<p {...look(p.x)} id="x" />')).toContain(
      '_$spread(_el$0, _$liveProps(() => look(p.x), { id: "x" }))',
    )
    expect(made('<Card {...rest} />')).toContain('_$c(Card, rest)')
    expect(made('<Card {...rest} a={1} />')).toContain('_$c(Card, _$mergeProps(rest, { a: 1 }))')
    expect(ssr('export const A = (p) => <p {...p.all} id="x" />').code).toContain(
      '_$mergeProps(p.all, { id: "x" })',
    )
  })

  test('keeps render-function children as plain functions', () => {
    const { code } = dom('export const A = (p) => <For each={p.items}>{(i) => <li>{i}</li>}</For>')
    expect(code).toContain('children: (i) =>')
    expect(code).not.toContain('children: () => (i)')
  })

  test('only a module with a `<For>` loads what moves the fewest rows', () => {
    const called = (jsx: string) =>
      dom(`import { For } from 'fyrqo'; export const A = (p) => ${jsx}`).code.includes('_$rows();')
    expect(called('<ul><For each={p.list}>{(x) => <li>{x}</li>}</For></ul>')).toBe(true)
    expect(called('<ul>{p.list.map((x) => <li>{x}</li>)}</ul>')).toBe(false)
  })

  test('fragments become arrays', () => {
    const { code } = dom('export const A = (p) => <><a /> {p.x}</>')
    expect(code).toMatch(/\[_tmpl\$0\(\), " ", \(\) => p\.x\]/)
  })

  test('a fragment with one part can stand behind any operator', () => {
    const one = '<>{p.x}</>'
    for (const expression of [
      `p.on && ${one}`,
      `p.on ?? ${one}`,
      `p.on ? ${one} : 1`,
      `[${one}, ...p.list]`,
      `show(${one})`,
      `<Card icon={p.on && ${one}}>${one}</Card>`,
      `<p>{p.on || ${one}}</p>`,
    ])
      for (const { code } of [dom, ssr].map((made) =>
        made(`export const A = (p) => ${expression}`),
      ))
        expect(() => new Bun.Transpiler({ loader: 'js' }).transformSync(code)).not.toThrow()
  })

  test('detects reads nested in expressions but not inside callbacks', () => {
    const { code } = dom(
      'export const A = (p) => <p title={1 + p.n} data-x={x as string}>{a ? p.b : 2}<>y</>{() => p.c}</p>',
    )
    expect(code).toContain('_$attr(_el$0, "title", () => 1 + p.n)')
    expect(code).toContain('_$attr(_el$0, "data-x", x as string)')
    expect(code).toContain('() => a ? p.b : 2')
    expect(code).toContain('_$insert(_el$0, () => p.c) })')
  })

  test('a part of a drawing or of a formula is parsed as one', () => {
    const { code } = dom('export const A = () => <path d="M0" />')
    expect(code).toContain('_$template(" <svg><path d=\\"M0\\"></path></svg>")')
    const around = (jsx: string) =>
      dom(`export const A = (p) => ${jsx}`)
        .code.split('_$template("')
        .slice(1)
        .map((html) => /^ <(\w+)>/.exec(html)?.[1] ?? 'html')
    for (const tag of SVG_ELEMENTS) expect([tag, around(`<${tag} />`)]).toEqual([tag, ['svg']])
    for (const tag of MATHML_ELEMENTS) expect([tag, around(`<${tag} />`)]).toEqual([tag, ['math']])
    expect(around('<svg><g /></svg>')).toEqual(['html'])
    // A link is one of what is around it, or of what is in it.
    expect(around('<a href="/" />')).toEqual(['html'])
    expect(around('<a href="/"><circle r="1" /></a>')).toEqual(['svg'])
    expect(around('<a href="/"><mi>x</mi></a>')).toEqual(['math'])
    expect(around('<svg>{p.on && <a href="/">{p.x}</a>}</svg>')).toEqual(['svg', 'html'])
    expect(around('<svg><Show when={p.on}><a href="/" /></Show></svg>')).toEqual(['svg', 'html'])
    expect(around('<math>{p.on && <a href="/" />}</math>')).toEqual(['math', 'html'])
    expect(around('<svg><foreignObject>{p.on && <a href="/" />}</foreignObject></svg>')).toEqual([
      'html',
      'html',
    ])
  })

  test('parts are compared where one can stand in the place of another', () => {
    const compares = (source: string) => dom(source).code.includes('_$compare();')
    const apart = [
      'export const A = (p) => <button onClick={p.f}>{p.n}</button>',
      // Parts with another root tag each. The components of `fyrqo` show what they are given.
      `import { For, Show } from 'fyrqo'
      export const A = (p) => <div onClick={p.f}>
        <Show when={p.on} fallback={<i>no</i>}><b>yes</b></Show>
        <For each={p.list}>{(x) => <li>{x}</li>}</For>
      </div>`,
      'const Row = (p) => <li>{p.x}</li>; export function A(p) { return <ul onClick={p.f}><Row x={1} /></ul> }',
      // What other files use as a component is compared there.
      `const row = (x) => <li>{x}</li>
      export const Icon = () => <svg />
      export const size = 1
      export const A = (p) => <ul onClick={p.f}>{p.list.map(row)}</ul>`,
    ]
    for (const source of apart) expect([source, compares(source)]).toEqual([source, false])
    const alike = [
      'export const A = (p) => <div onClick={p.f}>{p.on ? <b>yes</b> : <b>no</b>}</div>',
      "import { Icon } from './Icon.tsx'; export const A = (p) => <button onClick={p.f}><Icon /></button>",
      'export const A = (p) => <button onClick={p.f}><p.icon /></button>',
      // Without an island its parts are for those of other files.
      'export const Icon = () => <b>x</b>',
      'export const row = (x) => <li>{x}</li>; export const A = (p) => <ul onClick={p.f} />',
      'const icon = <i />; export const A = (p) => <ul onClick={p.f} />; export { icon as star }',
    ]
    for (const source of alike) expect([source, compares(source)]).toEqual([source, true])
  })

  test('a template tells whether its elements without a value show nothing, and stands once', () => {
    const made = (jsx: string) =>
      [...dom(`export const A = (p) => ${jsx}`).code.matchAll(/_\$template\((".*?")\);/g)].map(
        (m) => JSON.parse(m[1] ?? ''),
      )
    expect(made('<td>{p.x}</td>')).toEqual(['<td></td>'])
    expect(made('<td></td>')).toEqual(['<td></td> '])
    expect(made('<tr><td>{p.x}</td><td class="no" /></tr>')).toEqual([
      '<tr><td><!></td><td class="no"></td></tr> ',
    ])
    // These can have content that is not in the source.
    for (const filled of [
      '<div ref={p.r} />',
      '<p innerHTML={p.html} />',
      '<x-tabs />',
      '<p {...p.all} />',
      '<textarea />',
    ])
      expect(made(filled)[0]).not.toEndWith(' ')
    expect(made('p.on ? <td>{p.x}</td> : <td>{p.y}</td>')).toEqual(['<td></td>'])
    // A space stands for a value of an attribute where that tells templates with the same tags apart.
    expect(made('p.on ? <p class={p.c} title={p.t}>{p.x}</p> : <p title={p.t}>{p.y}</p>')).toEqual([
      '<p class=" " title=" "></p>',
      '<p title=" "></p>',
    ])
    expect(made('p.on ? <p class={p.c}>{p.x}</p> : <p class={p.d} lang="en">{p.y}</p>')).toEqual([
      '<p></p>',
      '<p lang="en"></p>',
    ])
    // Not one that the browser would act on before it has its value.
    expect(made('p.on ? <img src={p.a} alt="A" /> : <img alt="B" />')).toEqual([
      '<img alt="A">',
      '<img alt="B">',
    ])
    expect(made('p.on ? <x-a open={p.a}><b /></x-a> : <x-a><b /></x-a>')).toEqual([
      '<x-a><b></b></x-a>',
    ])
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
    expect(code).toContain('_$template("<ul><li>a</li><li><!> b</li><!></ul>")')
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
      '_$ssr(`<p class="x"${_$ssrAttr("title", p.t)}>Hi ${_$put(_$at(), p.name)}<br></p>`)',
    )
    expect(code).not.toContain('onClick')
  })

  test('writes an attribute that is always a text as markup', () => {
    const { code } = ssr('export const A = (p) => <li className={`row ${p.kind}`} title={p.t} />')
    expect(code).toContain('<li class="row ${_$part(p.kind)}"${_$ssrAttr("title", p.t)}>')
  })

  test('the words of a template in an attribute are markup, and what stands between is escaped by itself', () => {
    const { code } = ssr(
      'export const A = (p) => <li title={`"a" & \\n<${p.a}${p.b}\'>`} id={`${p.id}`} />',
    )
    expect(code).toContain(
      ' title="&quot;a&quot; &amp; \\n&lt;${_$part(p.a)}${_$part(p.b)}&#39;&gt;" id="${_$part(p.id)}"',
    )
    const run = new Function(
      '_$ssr',
      '_$part',
      `${code.slice(code.indexOf('export')).replace('export const A =', 'return')}`,
    )
    const values = [
      0,
      -0,
      1e21,
      Number.NaN,
      5n,
      null,
      undefined,
      true,
      '<b>',
      "'",
      '&amp;',
      '',
      'x'.repeat(50) + '"',
      [1, '<'],
      { toString: () => '"o"' },
    ]
    const draw = run((html: string) => html, part)
    for (const a of values)
      for (const b of values)
        expect(draw({ a, b, id: a })).toBe(
          `<li title="${escapeHtml(`"a" & \n<${a}${b}'>`)}" id="${escapeHtml(`${a}`)}"></li>`,
        )
    expect(() => draw({ a: Symbol('s'), b: 1, id: 1 })).toThrow(TypeError)
  })

  test('marks dynamic children for hydration, except in raw text elements', () => {
    const { code } = ssr(
      'export const A = (p) => <div>{p.a}<Card />{p.b}<title>{p.t}</title><textarea>{p.v}</textarea></div>',
    )
    expect(code).toContain('${_$put(_$at(), p.a)}${_$hole(_$c(Card, {}))}${_$put(_$at(), p.b)}')
    // `false`: without the marks around the children of an island either.
    expect(code).toContain('_$esc(() => p.t, false)')
    expect(code).toContain('_$esc(() => p.v, false)')
  })

  test('keeps every text as it is: nothing in one starts a value or ends the template', () => {
    const { code } = ssr(
      'export const A = (p) => <p title="`${1}`">{"`"}` ${"$"}{p.price} $&#123;no&#125; \\\\n \\` &lt;/script&gt; {p.name}$</p>',
    )
    const made = code.slice(code.indexOf('_$ssr('))
    const text: unknown = new Function('_$ssr', '_$put', '_$at', '_$hole', 'p', `return ${made}`)(
      (html: string) => html,
      (_place: number, value: unknown) => value,
      () => 0,
      (value: unknown) => value,
      { price: 5, name: 'tea' },
    )
    expect(text).toBe('<p title="`${1}`">`` $$5 $&#123;no&#125; \\\\n \\` &lt;/script&gt; tea$</p>')
  })

  test('content that is written out in the JSX is in the element, on both sides', () => {
    const src = `export const A = () => <p><i innerHTML="<b>1 &amp; 2</b>" /><i textContent="a < b" /><i innerHTML={'<u>x</u>'} /></p>`
    expect(dom(src).code).toContain(
      `_$template("<p><i><b>1 & 2</b></i><i>a &lt; b</i><i><u>x</u></i></p>")`,
    )
    const { code } = ssr(src)
    expect(code).toContain(`_$raw("<b>1 & 2</b>")`)
    expect(code).toContain(`_$esc("a < b", false)`)
    expect(code).not.toMatch(/innerHTML|textContent/)
  })

  test('handles innerHTML, spread and self-closing elements', () => {
    const { code } = ssr('export const A = (p) => <div {...p} innerHTML={p.html} />')
    expect(code).toContain(
      '_$ssrTag("div", _$mergeProps(p, _$props("*innerHTML", { innerHTML: () => p.html })))',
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

test('only a custom element has properties for its data', () => {
  const page = '(p) => <><x-chart labels={p.labels} row-label={`${p.n}`}/><i title={p.t}/></>'
  const server = ssr(`export default ${page}`).code
  expect(server).toContain('_$ssrAttr("labels", p.labels, true)')
  expect(server).toContain('_$ssrAttr("title", p.t)')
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
})
test('a constant with JSX is data, and what shows it needs the browser', () => {
  const cell = 'cell: (row, remove) => <button onClick={() => remove(row.id)}>Remove</button>'
  for (const constant of [
    `const COLUMNS = [{ ${cell} }]`,
    `export const COLUMNS = { Name: { ${cell} } }`,
    `const COLUMNS = defineColumns((column) => [column({ ${cell} })])`,
    `const COLUMNS = NAMES.map((name) => ({ name, ${cell} }))`,
    'const COLUMNS = <button onClick={go}>Go</button>',
    `const columns = [{ ${cell} }]\nconst COLUMNS = { all: columns }`,
    `const button = wrap(() => <button onClick={go}>Go</button>)\nconst COLUMNS = [button]`,
  ])
    expect([
      constant,
      ssr(`${constant}
        export function Table(p) { return <table>{show(COLUMNS, p.rows)}</table> }
        export function Title() { return <h1>Rows</h1> }`).islands,
    ]).toEqual([constant, ['Table']])
  expect(
    ssr(`const columns = [{ ${cell} }]
      export function Users() { return <table>{show(columns)}</table> }
      export function Table({ columns }) { return <table>{show(columns)}</table> }
      export function Title(p) { return <h1>{p.columns}</h1> }`).islands,
  ).toEqual(['Users'])
  expect(
    ssr(`'use island'
      const Icon = <svg />
      const STEPS = [{ title: 'One', body: <p>First</p> }]
      const Rows = STEPS.map((step) => <li>{step.title}</li>)
      export function Tabs() { return <div>{Icon}{Rows}{STEPS[0].body}</div> }`).islands,
  ).toEqual(['Tabs'])
})
test('a component that only a call or an object makes is refused by its name', () => {
  const button = '() => <button onClick={go}/>'
  for (const [code, name] of [
    [`const Widgets = {\n Save: ${button} }`, '2: Widgets.Save'],
    [`const Save = memo(${button})`, '1: Save'],
    [`const Save = styled('x', memo(${button}))`, '1: Save'],
    [`const Save = small ? ${button} : () => <b />`, '1: Save'],
    [`const FAQ = memo(${button})\nconst Page = () => <FAQ />`, '1: FAQ'],
    [
      `const menu = 1\nconst UI = { item: ${button} }\nconst Page = () => <UI.item />`,
      '2: UI.item',
    ],
    [`export default memo(${button})`, '1: The default export'],
  ] as const)
    expect(() => ssr(code)).toThrow(
      `x.tsx:${name} needs the browser, but it is not a function of its own. Declare interactive components as named top-level functions`,
    )
  expect(ssr('const Save = memo(() => <b />)').islands).toEqual([])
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
