/** Values that are of one kind or another, and what asks which. */

export const MIXED_FILES = {
  'src/routes/any/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
type Any = string | number
interface Cell { value: Any | null; more?: boolean | string }
const read = (text: string): Any => (/^-?\\d/.test(text) ? Number(text) : text)
const size = (value: Any | bigint | undefined): number => {
  if (value === undefined) return -1
  if (typeof value === 'bigint') return Number(value * 2n)
  return typeof value === 'string' ? value.length : value * 2
}
const kind = (value: Any | boolean): string => {
  switch (typeof value) {
    case 'string':
      return 'text ' + value.toUpperCase()
    case 'number':
      return \`number \${value.toFixed(1)}\`
    default:
      return value ? 'yes' : 'no'
  }
}
export const GET: EndpointHandler = ({ url }) => {
  const all = (url.searchParams.get('q') ?? 'a,1,b,-0,0,,2.5').split(',').map(read)
  const cells = all.map((value, i): Cell => (i % 2 ? { value, more: i > 2 } : { value: value || null, more: 'x' }))
  const [first = 0] = all
  let last: Any = 'none'
  for (const one of all) if (one) last = one
  const same = all.filter((one) => one === first).length
  const byName: Record<string, number> = {}
  for (const one of all) byName[one] = size(one)
  return json({
    all, cells, last, same, byName,
    kinds: [...all.map(kind), kind(all.length > 3)], sizes: [...all.map(size), size(undefined), size(12345678901234567890n)],
    texts: all.map((one) => \`<\${one}>\`), joined: all.join('-'), as: all.map(String), numbers: all.map(Number), true: all.filter(Boolean),
    has: [all.includes('a'), all.includes(0), all.includes(1)], at: cells.map(({ value }) => (value === null ? 'null' : typeof value)),
    either: all.length > 2 ? 'many' : all.length, pick: cells.find(({ value }) => value === 1)?.more ?? 'none', plus: first + '!',
    types: [typeof all, typeof first, typeof url.searchParams.get('no'), typeof undefined, typeof null, typeof read],
  })
}
`,
  'src/routes/shown/+page.tsx': `import type { PageProps } from 'fyrqo'
const Item = (props: { label: string | number; note?: string | number | boolean }) => (
  <li title={String(props.label)} data-note={props.note === true ? 'yes' : undefined}>
    {props.label} {props.note}
    {typeof props.label === 'number' && props.label > 1 && <b>{props.label + 1}</b>}
  </li>
)
export default function Shown(props: PageProps<'/shown'>) {
  const n = () => Number(props.url.searchParams.get('n') ?? 2)
  return (
    <ul tabindex={n() > 2 ? '0' : n()}>
      <Item label="<b>" note />
      <Item label={n()} note={n() > 2 ? n() : 'low'} />
      <Item label={n() / 2} note={false} />
    </ul>
  )
}
`,
}
export const MIXED_PATHS = [
  ...['', '?q=', '?q=1', '?q=1,1,1', '?q=a,a,-1.5,1e21', '?q=-,-x', '?q=1,x,1'].map(
    (q) => `/any${q}`,
  ),
  ...['', '?n=3', '?n=1', '?n=x'].map((q) => `/shown${q}`),
]
