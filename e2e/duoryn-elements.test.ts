/**
 * End-to-end: elements as values in a server in Duoryn: given to components, kept in lists, tables and variables, and
 * asked whether they are there. Each page is the one of the app on Bun alone, whoever answers. Skipped without the compiler
 * (`FYRQO_DUORYN`) and where Duoryn has no program for the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type Both, bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'

/** A card with properties of its own type: an odd element in one of them says nothing of those in another. */
const CARD = (own: string, body: string, props = 'props'): string =>
  `const Card = (${props}: { icon?: JSX.Element; children?: JSX.Element; ${own}?: string }) => ${body}`
/** What is left out, or not there, as nothing else is. */
const CARDS =
  '<div><Card icon={<b>x</b>} /><Card /><Card icon={q ? <u>q</u> : undefined} /><Card icon={<b>{q}</b>}>a</Card></div>'
/** Also `null`, and a text that is empty for some requests. */
const LOOSE =
  '<div><Card icon={<b>x</b>} /><Card /><Card icon={q && <u>q</u>}>{q}</Card><Card icon={null}>a</Card></div>'
const ITEMS =
  'interface Item { icon?: JSX.Element; text: string }\nconst ITEMS: Item[] = [{ icon: <b>i</b>, text: "a" }, { text: "b" }]'
const ICONS = 'const ICONS: Record<string, JSX.Element> = { a: <b>a</b>, x: <i>x</i> }'

/** What only JavaScript tells apart: `null` from what is left out, or an element that shows nothing from none. */
const STAYS = new Set([
  'odd',
  'compared-with-null',
  'null-or-left-out',
  'default-and-null',
  'set-to-something-odd',
  'pushed',
  'given-in-a-list',
  'null-in-a-table',
])

/** What stands before the page, and what it gives. */
const PAGES: Readonly<Record<string, readonly [before: string, body: string]>> = {
  'or-default': [CARD('a', '<p>{props.icon ?? <i>default</i>}</p>'), CARDS],
  'or-other': [CARD('b', '<p>{props.icon || <i>default</i>}</p>'), LOOSE],
  'default-in-a-pattern': [CARD('c', '<p>{icon}</p>', '{ icon = <i>default</i> }'), CARDS],
  'where-given': [CARD('d', '<p>{props.icon && <s>{props.icon}</s>}{props.children}</p>'), LOOSE],
  'either-way': [CARD('e', '<p>{props.icon ? <s>{props.icon}</s> : "no"}</p>'), LOOSE],
  show: [
    CARD('f', '<p><Show when={props.children} fallback="none"><s>{props.children}</s></Show></p>'),
    LOOSE,
  ],
  compared: [
    CARD('g', '<p>{props.icon === undefined ? "none" : 1}{props.icon == null ? "null" : 2}</p>'),
    CARDS,
  ],
  odd: [
    CARD('h', '<p>{props.icon ? <b>{props.icon}</b> : "no"}</p>'),
    '<div><Card icon={0} /><Card icon={<></>} /><Card icon={[]} /><Card icon={true} /><Card icon="" /><Card icon={"0"} /><Card icon={<>{q}</>} /></div>',
  ],
  'from-a-component': [
    `const Mark = (p: { on: boolean }) => (p.on ? <b>on</b> : null)\n${CARD('i', '<p>{props.icon ? <b>{props.icon}</b> : "no"}{props.icon ?? "none"}</p>')}`,
    "<div><Card icon={<Mark on={q === 'a'} />} /><Card icon={<Mark on />} /></div>",
  ],
  'in-a-variable': [
    '',
    '{ const note = q ? <b>{q}</b> : null; return <div>{note ?? <i>none</i>}{note && <p>there</p>}</div> }',
  ],
  'set-later': [
    '',
    "{ let icon: JSX.Element = null; if (q) icon = <b>{q}</b>; return <p>{icon}{icon ?? 'none'}</p> }",
  ],
  'from-a-table': [ICONS, '<p>{ICONS[q]}|{ICONS.a}</p>'],
  'from-a-table-or-default': [ICONS, "<p>{ICONS[q] ?? <u>none</u>}{ICONS[q] ? 'yes' : 'no'}</p>"],
  'from-a-list': [
    '',
    "{ const all = [<b>a</b>, <i>b</i>]; return <p>{all[Number(q)]}{all[0]}{all.at(-1)}{all[Number(q)] ?? 'none'}</p> }",
  ],
  'from-a-list-alone': [
    '',
    '{ const all = [<b>a</b>, <i>b</i>]; return <p>{all[Number(q)]}{all[0]}{all.at(-1)}</p> }',
  ],
  'in-rows': [ITEMS, '<ul>{ITEMS.map((one) => <li>{one.icon}{one.text}</li>)}</ul>'],
  'in-rows-where-given': [
    ITEMS,
    '<ul>{ITEMS.map((one) => <li>{one.icon && <s>{one.icon}</s>}{one.text}</li>)}</ul>',
  ],
  'compared-with-null': [
    CARD('l', '<p>{props.icon == null ? "null" : 2}{null !== props.icon && 1}</p>'),
    '<div><Card icon={null} /><Card icon={<b>x</b>} /></div>',
  ],
  'null-or-left-out': [
    CARD('m', '<p>{props.icon === undefined ? "none" : 1}{props.icon ?? "null"}</p>'),
    '<div><Card icon={null} /><Card /></div>',
  ],
  'default-and-null': [
    CARD('n', '<p>{icon}</p>', '{ icon = <i>default</i> }'),
    '<div><Card icon={null} /><Card /></div>',
  ],
  'set-to-something-odd': [
    '',
    "{ let icon: JSX.Element = <b>x</b>; if (q) icon = <></>; return <p>{icon ? 'yes' : 'no'}{icon ?? 'none'}</p> }",
  ],
  'set-when-missing': [
    '',
    "{ let icon: JSX.Element = null; if (q === 'a') icon = <b>a</b>; icon ??= <i>later</i>; return <p>{icon}</p> }",
  ],
  'set-in-a-switch': [
    '',
    "{ let el: JSX.Element; switch (q) { case 'a': el = <b>A</b>; break; default: el = <i>o</i> } return <p>{el}</p> }",
  ],
  pushed: [
    '',
    "{ const all: JSX.Element[] = [<b>x</b>]; if (q) all.push(null); if (q === 'a') all.push(<></>); return <p>{all[1] === undefined ? 'none' : 'null'}{all[0] ? 1 : 2}{all[2] ? 1 : 2}</p> }",
  ],
  'given-in-a-list': [
    'const icons = (on: string): JSX.Element[] => (on ? [<b>{on}</b>, null] : [])',
    "<p>{icons(q)[0] ?? 'none'}{icons(q)[1] === undefined ? 'left out' : 'null'}</p>",
  ],
  'null-in-a-table': [
    'const ICONS: Record<string, JSX.Element> = { a: null, x: <i>x</i>, 1: <></> }',
    "<p>{ICONS[q] ?? 'none'}{ICONS[q] === undefined ? 1 : 2}</p>",
  ],
  'component-chosen': [
    'const A = () => <b>A</b>\nconst B = () => <i>B</i>',
    '{ const One = q ? A : B; const both = [A, B]; return <div><One />{both.map((Each) => <Each />)}</div> }',
  ],
  'component-from-a-table': [
    "const VIEWS: Record<string, (p: { size?: number }) => JSX.Element> = { a: (p) => <b>{p.size ?? 'any'}</b>, x: () => <i>x</i> }\nconst Icon = (props: { name: string }) => { const One = VIEWS[props.name]; if (!One) return null; return <One size={2} /> }",
    '<p><Icon name={q} />{<Icon name="a" />}{VIEWS[q] ? "there" : "none"}</p>',
  ],
  'component-as-a-property': [
    'const Star = (p: { size?: number }) => <u>{p.size ?? 1}</u>\nconst Button = (props: { icon?: (p: { size?: number }) => JSX.Element; label: string }) => { const Icon = props.icon; return <button type="button">{props.icon && <props.icon size={3} />}{Icon ? <Icon /> : "-"}{props.label}</button> }',
    '<p><Button icon={Star} label={q} /><Button label="n" /></p>',
  ],
  'component-with-children': [
    'const Row = (p: { n: number; children?: JSX.Element }) => <li>{p.n}{p.children}</li>\nconst List = (props: { of: number[]; as: (p: { n: number; children?: JSX.Element }) => JSX.Element }) => { const One = props.as; return <ul>{props.of.map((n) => <One n={n}><b>{n}</b>!</One>)}</ul> }',
    '<List of={[1, 2, q.length]} as={Row} />',
  ],
  'component-inside': [
    '',
    '{ const Box = (p: { title: string; children?: JSX.Element }) => <section><h2>{p.title}</h2>{p.children}{q}</section>; return <div><Box title="a">x{q}</Box><Box title={q} /></div> }',
  ],
}

const page = ([before, body]: readonly [string, string]): string =>
  `import { ${before.includes('<Show') ? 'Show, ' : ''}type JSX } from 'fyrqo'
import type { PageProps } from 'fyrqo/router'
${before}
export default function Page(props: PageProps) {
  const q = props.url.searchParams.get('q') ?? ''
  ${body.startsWith('{') ? body.slice(1, -1) : `return ${body}`}
}
`

describe.skipIf(!hasDuoryn)('elements as values in a server in Duoryn', () => {
  let app: ReturnType<typeof bothServers>
  let both: Both
  beforeAll(async () => {
    const files = Object.entries(PAGES).map(([name, one]) => [
      `src/routes/${name}/+page.tsx`,
      page(one),
    ])
    app = bothServers('duoryn-elements', Object.fromEntries(files))
    both = await app.serve('elements', '')
  }, 600_000)
  afterAll(() => app?.end())

  test('the program draws all but those that it can not tell apart', () => {
    const stays = [
      ...both.log.split('Duoryn answers these too')[0]!.matchAll(/^ {2}\/(\S+): line/gm),
    ]
    expect(stays.map(([, name]) => name).sort()).toEqual([...STAYS].sort())
  })

  for (const name of Object.keys(PAGES))
    test(name, async () => {
      for (const query of ['', '?q=a', '?q=x', '?q=1', '?q=0', '?q=%3Cb%3E%26'])
        expect(await got(both.duo, `/${name}${query}`), query).toEqual(
          await got(both.alone, `/${name}${query}`),
        )
    })
})
