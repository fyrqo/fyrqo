/**
 * End-to-end: elements as values in a server in Duoryn: given to components, kept in lists, tables and variables, and
 * asked whether they are there. Each page is the one of the app on Bun alone, whoever answers. Skipped without the compiler
 * (`FYRQO_DUORYN`) and where Duoryn has no program for the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type Both, bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'

const CARD = (body: string, props = 'props'): string =>
  `const Card = (${props}: { icon?: JSX.Element; children?: JSX.Element }) => ${body}`
const CARDS =
  '<div><Card icon={<b>x</b>} /><Card /><Card icon={q ? <u>q</u> : undefined} /><Card icon={q && <u>q</u>}>{q}</Card><Card icon={null}>a</Card></div>'
const ITEMS =
  'interface Item { icon?: JSX.Element; text: string }\nconst ITEMS: Item[] = [{ icon: <b>i</b>, text: "a" }, { text: "b" }]'
const ICONS = 'const ICONS: Record<string, JSX.Element> = { a: <b>a</b>, x: <i>x</i> }'

/** What stands before the page, and what it gives. */
const PAGES: Readonly<Record<string, readonly [before: string, body: string]>> = {
  'or-default': [CARD('<p>{props.icon ?? <i>default</i>}</p>'), CARDS],
  'or-other': [CARD('<p>{props.icon || <i>default</i>}</p>'), CARDS],
  'default-in-a-pattern': [CARD('<p>{icon}</p>', '{ icon = <i>default</i> }'), CARDS],
  'where-given': [CARD('<p>{props.icon && <s>{props.icon}</s>}{props.children}</p>'), CARDS],
  'either-way': [CARD('<p>{props.icon ? <s>{props.icon}</s> : "no"}</p>'), CARDS],
  show: [
    CARD('<p><Show when={props.children} fallback="none"><s>{props.children}</s></Show></p>'),
    CARDS,
  ],
  compared: [
    CARD('<p>{props.icon === undefined ? "none" : 1}{props.icon == null ? "null" : 2}</p>'),
    CARDS,
  ],
  odd: [
    CARD('<p>{props.icon ? <b>{props.icon}</b> : "no"}</p>'),
    '<div><Card icon={0} /><Card icon={<></>} /><Card icon={[]} /><Card icon={true} /><Card icon="" /><Card icon={"0"} /><Card icon={<>{q}</>} /></div>',
  ],
  'from-a-component': [
    `const Mark = (p: { on: boolean }) => (p.on ? <b>on</b> : null)\n${CARD('<p>{props.icon ? <b>{props.icon}</b> : "no"}{props.icon ?? "none"}</p>')}`,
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

  for (const name of Object.keys(PAGES))
    test(name, async () => {
      for (const query of ['', '?q=a', '?q=x', '?q=1', '?q=0', '?q=%3Cb%3E%26'])
        expect(await got(both.duo, `/${name}${query}`), query).toEqual(
          await got(both.alone, `/${name}${query}`),
        )
    })
})
