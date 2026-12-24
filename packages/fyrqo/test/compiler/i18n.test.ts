import { describe, expect, test } from 'bun:test'
import { compile, localize } from '../../src/compiler/index.ts'

/** Ids in order of first appearance, as the build assigns them. */
function run(src: string, options: Parameters<typeof localize>[2] = {}) {
  const keys = localize(src, 'x.tsx', options).messages.map((m) => m.key)
  const ids = new Map<string, number>()
  for (const k of keys) if (!ids.has(k)) ids.set(k, ids.size)
  return localize(src, 'x.tsx', { ...options, id: (k) => ids.get(k) })
}
const msgs = (src: string, options: Parameters<typeof localize>[2] = {}) =>
  localize(src, 'x.tsx', options).messages.map((m) => m.msgid)

describe('extraction', () => {
  test('JSX text, one message per sentence across inline elements', () => {
    expect(
      msgs('const A = () => <p>Start free, upgrade to <strong>{seats} seats</strong>.</p>'),
    ).toEqual(['Start free, upgrade to <0>{seats} seats</0>.'])
  })

  test('elements side by side without text between them are separate messages', () => {
    expect(
      msgs('const A = () => <nav><a href="/">Home</a> <a href="/about">About us</a></nav>'),
    ).toEqual(['Home', 'About us'])
  })

  test('block elements and components split messages', () => {
    expect(
      msgs('const A = () => <div><h1>Pricing</h1><p>Pick a plan</p><Card>Inside</Card>After</div>'),
    ).toEqual(['Pricing', 'Pick a plan', 'Inside', 'After'])
  })

  test('code, pre, kbd and translate="no" are skipped; inside a sentence they are tags', () => {
    expect(
      msgs('const A = () => <div><pre>npm i</pre><code>x</code><p translate="no">Fyrqo</p></div>'),
    ).toEqual([])
    expect(msgs('const A = () => <p>Run <code>bun dev</code> to start</p>')).toEqual([
      'Run <0/> to start',
    ])
  })

  test('attributes from the list, not others', () => {
    expect(
      msgs('const A = () => <img alt="A fjord" src="/a.jpg" class="hero" title="Fjord" />'),
    ).toEqual(['A fjord', 'Fjord'])
  })

  test('string literals in JSX expressions; numbers and code are not text', () => {
    expect(msgs('const A = () => <p>{ok ? "Saved" : "Not saved"}</p>')).toEqual([
      'Saved',
      'Not saved',
    ])
    expect(msgs('const A = () => <p>{42}{"/path"}{"—"}</p>')).toEqual([])
  })

  test('slots: names, members, numbered on collision or expressions', () => {
    expect(
      msgs(
        'const A = () => <p>Hi {user.name}, you have {items.length + 1} items from {a.name}</p>',
      ),
    ).toEqual(['Hi {name}, you have {0} items from {1}'])
  })

  test('whitespace: runs collapse, entities decode, text is escaped', () => {
    expect(msgs('const A = () => <p>\n  Hello   &amp;\n  welcome {"{x}"}\n</p>')).toEqual([
      'Hello & welcome \\{x}',
    ])
  })

  test('comment directives', () => {
    expect(
      msgs(
        'const A = () => <div>{/* @i18n-ignore */}<p>Skip</p>{/* @i18n-context: verb */}<button>Save</button>{/* @i18n-note: Short */}<p>Keep</p></div>',
      ),
    ).toEqual(['Save', 'Keep'])
    const m = localize(
      'const A = () => <div>{/* @i18n-context: verb */}<button>Save</button></div>',
      'x.tsx',
    ).messages[0]
    expect(m?.context).toBe('verb')
    expect(m?.key).toBe('verb\u0004Save')
    expect(msgs('// @i18n-ignore-file\nconst A = () => <p>Hello</p>')).toEqual([])
  })

  test('plural() is one message with msgid_plural; select() branches are messages', () => {
    const src = `import { plural, select } from 'fyrqo/i18n'
const A = () => <p>{plural(n, { one: '# item', other: '# items' })} {select(g, { female: 'She', other: 'They' })}</p>`
    const m = localize(src, 'x.tsx').messages
    expect(m.map((x) => [x.msgid, x.plural])).toEqual([
      ['# item', '# items'],
      ['She', undefined],
      ['They', undefined],
    ])
  })

  test('head export strings are head messages', () => {
    const m = localize(
      "export const head = { title: 'Pricing', description: 'Plans for teams', meta: [{ name: 'og:title', content: 'Plans' }] }",
      'x.tsx',
    ).messages
    expect(m.map((x) => [x.msgid, x.head])).toEqual([
      ['Pricing', true],
      ['Plans for teams', true],
      ['Plans', true],
    ])
  })

  test('script strings only with the heuristic or forced', () => {
    const src = `function f() { const a = 'Something went wrong'; const b = 'btn-primary'; return [a, b] }`
    expect(msgs(src)).toEqual([])
    expect(msgs(src, { scripts: true })).toEqual(['Something went wrong'])
    expect(msgs("const x = /* @i18n */ 'Hi'")).toEqual(['Hi'])
  })

  test('title is one string message', () => {
    expect(msgs('const A = () => <title>Docs: {name}</title>')).toEqual(['Docs: {name}'])
  })
})

describe('rewrite', () => {
  test('a sentence becomes m() with slots and tags', () => {
    const { code } = run(
      'const A = () => <p>Start free, upgrade to <strong>{seats} seats</strong>.</p>',
    )
    expect(code).toContain(
      '<p>{__fq_m(0, "Start free, upgrade to <0>{seats} seats</0>.", { seats: seats }, [(__c) => <strong>{__c}</strong>])}</p>',
    )
    expect(code).toContain('import { m as __fq_m } from "@fyrqo/i18n"')
  })

  test('attributes and literals become t(); links l()', () => {
    const { code } = run('const A = () => <a href="/docs" title="Docs">{ok ? "Yes" : x}</a>')
    expect(code).toContain('href={__fq_l("/docs")}')
    expect(code).toContain('title={__fq_t(0, "Docs")}')
    expect(code).toContain('__fq_t(1, "Yes")')
  })

  test('hreflang links to that locale; data-locale="off" is left', () => {
    expect(run('const A = () => <a href="/" hreflang="es">Español</a>').code).toContain(
      'href={__fq_l("/", "es")}',
    )
    expect(run('const A = () => <a href="/x" data-locale="off">X</a>').code).toContain('href="/x"')
    expect(
      run('const A = () => <a href="/" hreflang="es" translate="no">Español</a>').code,
    ).toContain('href={__fq_l("/", "es")}')
  })

  test('a link a custom element declares follows the locale, and only that one', () => {
    const componentAttributes = new Map([
      ['x-item', new Map([['href', 'link'] as const, ['heading', 'text'] as const])],
    ])
    const of = (src: string) => run(`const A = () => ${src}`, { componentAttributes }).code
    expect(of('<x-item href="/customers" heading="Customers" />')).toContain(
      '<x-item href={__fq_l("/customers")} heading={__fq_t(0, "Customers")} />',
    )
    expect(of('<x-item href={to} hreflang="es">Clientes</x-item>')).toContain(
      'href={__fq_l(to, "es")}',
    )
    expect(of('<p translate="no"><x-item href="/a" /></p>')).toContain('href={__fq_l("/a")}')
    for (const src of [
      '<x-item href="/a" data-locale="off" />',
      '<x-item to="/a" />',
      '<x-other href="/a" />',
      '<Item href="/a" />',
      '<x-item href="https://a.dev/" />',
    ])
      expect(of(src)).toContain(src)
  })

  test('with `query` routing a form that sends GET has the language as its last field', () => {
    const of = (src: string, queryParam?: string) =>
      run(`const A = () => ${src}`, queryParam ? { queryParam } : {}).code
    const field = '<input type="hidden" name={"lang"} value={__fq_locale()} />'
    const search = '<form action={__fq_l("/search")}><input name="q" />'
    expect(of('<form action="/search"><input name="q" /></form>', 'lang')).toContain(
      `${search}${field}</form>`,
    )
    expect(of('<form action="/search"><input name="q" /></form>')).toContain(`${search}</form>`)
    // Its own text is a sentence, which ends where the field begins.
    const words = of('<form method="GET">Search <b>all</b></form>', 'lang')
    expect(words).toContain(`[(__c) => <b>{__c}</b>])}${field}</form>`)
    expect(of('<form translate="no"><input name="q" /></form>', 'lang')).toContain(field)
    // One that sends its fields in the body, says no, or has the field itself: the switch of a page without scripts.
    for (const src of [
      '<form method="post"><input name="q" /></form>',
      '<form method={how}><input name="q" /></form>',
      '<form {...rest}><input name="q" /></form>',
      '<form data-locale="off"><input name="q" /></form>',
      '<form>{open && <select name="lang" />}</form>',
      // Another site is told nothing.
      '<form action="https://find.dev/"><input name="q" /></form>',
      '<form action="//find.dev/"><input name="q" /></form>',
    ])
      expect(of(src, 'lang')).toContain(src)
    expect(of('<form action=""><input name="q" /></form>', 'lang')).toContain(field)
    for (const mode of ['dom', 'ssr'] as const)
      expect(
        compile('export const A = () => <form><input name="q" /></form>', 'x.tsx', {
          mode,
          i18n: { id: () => undefined, queryParam: 'lang' },
        }).code,
      ).toContain('locale as __fq_locale')
  })

  test('surrounding whitespace is kept; the output compiles', () => {
    const src = 'export const A = () => <p>\n  Hello <b>{name}</b>!\n</p>'
    const { code } = run(src)
    expect(code).toContain(
      '<p>\n  {__fq_m(0, "Hello <0>{name}</0>!", { name: name }, [(__c) => <b>{__c}</b>])}\n</p>',
    )
    const ids = new Map([['Hello <0>{name}</0>!', 0]])
    for (const mode of ['dom', 'ssr'] as const)
      expect(() => compile(src, 'x.tsx', { mode, i18n: { id: (k) => ids.get(k) } })).not.toThrow()
  })

  test('plural gets its id; source language when the file has one', () => {
    const src = `import { plural } from 'fyrqo/i18n'\nconst s = () => <p>{plural(n, { one: '# item', other: '# items' })}</p>`
    expect(run(src).code).toContain("plural(n, { one: '# item', other: '# items' }, 0)")
    expect(run(src, { lang: 'de' }).code).toContain(
      "plural(n, { one: '# item', other: '# items' }, 0, \"de\")",
    )
  })

  describe('the forms of plural()', () => {
    const call = (forms: string, count = 'n') =>
      `import { plural } from 'fyrqo/i18n'\nconst s = () => plural(${count}, ${forms})`
    /** The message, and the call as it is compiled. */
    const of = (forms: string, count?: string) => {
      const { messages, code } = run(call(forms, count))
      return [messages.map((m) => [m.msgid, m.plural]), /=> (.*)/.exec(code)?.[1]]
    }

    test('hold other values: templates and sums, one slot for one value', () => {
      expect(of('{ one: `# file in ${folder}`, other: `# files in ${folder}` }')).toEqual([
        [['# file in {folder}', '# files in {folder}']],
        'plural(n, { one: "# file in {folder}", other: "# files in {folder}" }, 0, "", { folder: folder })',
      ])
      expect(of("{ one: 'One row', other: n + ' rows of ' + size(all) }")).toEqual([
        [['One row', '{n} rows of {0}']],
        `plural(n, { one: 'One row', other: "{n} rows of {0}" }, 0, "", { n: n, 0: size(all) })`,
      ])
      expect(of('{ one: `# in ${a.name}, ${f(a)}`, other: `# in ${b.name}, ${f(a)}` }')).toEqual([
        [['# in {name}, {0}', '# in {1}, {0}']],
        'plural(n, { one: "# in {name}, {0}", other: "# in {1}, {0}" }, 0, "", { name: a.name, 0: f(a), 1: b.name })',
      ])
    })
    test('hold another plural()', () => {
      const inner = "plural(b, { one: '# folder', other: '# folders' })"
      const [messages, code] = of(
        `{ one: \`# file in \${${inner}}\`, other: \`# files in \${${inner}}\` }`,
      )
      expect(messages).toEqual([
        ['# folder', '# folders'],
        ['# folder', '# folders'],
        ['# file in {0}', '# files in {0}'],
      ])
      expect(code).toBe(
        `plural(n, { one: "# file in {0}", other: "# files in {0}" }, 1, "", { 0: ${inner.slice(0, -1)}, 0) })`,
      )
    })
    test('are texts: what looks like a slot, a tag or an escape stays', () => {
      expect(of(String.raw`{ few: '# <0>', other: '# points <5 km {a} \\' }`)).toEqual([
        [[String.raw`# points \<5 km \{a} \\`, String.raw`# points \<5 km \{a} \\`]],
        String.raw`plural(n, { few: "# \\<0>", other: "# points \\<5 km \\{a} \\\\" }, 0)`,
      ])
    })
    test('without words of their own are left as they are', () => {
      const forms = '{ one: `# ${labels.file}`, other: `# ${labels.files}` }'
      expect(run(call(forms))).toEqual({ code: call(forms), messages: [] })
    })
    test('written elsewhere are named with their line, unless the call says why', () => {
      for (const forms of [
        'FORMS',
        '{ one, other }',
        "{ one: '# file', other: many }",
        "{ one: '# file', other: a + b + ' files' }",
        "{ one: '# file', ...more }",
        "{ [key]: '# file', other: '# files' }",
        "{ one: '# file' }",
      ]) {
        const { code, messages, warnings } = run(call(forms))
        expect([forms, code, messages]).toEqual([forms, call(forms), []])
        expect(warnings).toEqual([
          { line: 2, text: expect.stringContaining('`plural()` is not translated here.') },
        ])
      }
      expect(run(call('FORMS').replace('plural(n', '/* @i18n-ignore */ plural(n')).warnings).toBe(
        undefined,
      )
    })
  })

  test('nothing to translate: the module is unchanged', () => {
    const src = 'const A = () => <div class="x">{n}</div>'
    expect(run(src).code).toBe(src)
  })
})

test('marked constants translate at reads and fields at access, preserving shadowed names', () => {
  const src = `export const title = /* @i18n */ 'Opening hours'
const nav=[{href:'/info', label: /* @i18n */ 'Details'}]
function View(){const local=/* @i18n */'Hours'; return <p>{title}{nav[0].label}{local}</p>}
function other(title:string){return {title}}`
  const result = run(src)
  expect(result.deferred?.get('title')).toBe('Opening hours')
  expect(result.code).toContain("const title = /* @i18n */ 'Opening hours'")
  expect(result.code).toContain('get label(){return __fq_t(1, "Details")}')
  expect(result.code).toContain('__fq_t(0, title)')
  expect(result.code).toContain('__fq_t(2, local)')
  expect(result.code).toContain('function other(title:string){return {title}}')
  expect(() => msgs("const frozen = String(/* @i18n */ 'Oops')")).toThrow(
    'x.tsx:1: translation would be fixed',
  )
  expect(() => msgs("const x = /* @i18n */ 'Oops';const eager = x")).toThrow('render function')
})

test('opted-in scripts skip protocol payloads, identifiers, class names and URLs', () => {
  expect(
    msgs(
      `function f(){
    const path='Machine Readable', id='Internal name', help='Pick a language'
    rpc('Remote action',{label:'Transport value'})
    const opts={className:'Main container',href:'https://example.com',value:'Internal value'}
    const names=items.map(()=> 'Choose a name')
    return [path,id,help,opts,names]
  }`,
      { scripts: true },
    ),
  ).toEqual(['Pick a language', 'Choose a name'])
})

test('keeps arithmetic grouped inside translated concatenations', () => {
  const { code, messages } = run(
    "const A = () => <p title={'Page ' + (index + 1)}>{'Total: ' + (price + tax) + ' EUR'}</p>",
  )
  expect(messages.map((m) => m.msgid)).toEqual(['Page {0}', 'Total: {0} EUR'])
  expect(code).toContain('"Page {0}", { 0: index + 1 }')
  expect(code).toContain('"Total: {0} EUR", { 0: price + tax }')
})
