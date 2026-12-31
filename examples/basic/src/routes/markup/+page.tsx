import { For, type HeadData, type PageProps, Show } from 'fyrqo'
import { Panel } from '../../components/Panel.tsx'
import { Read } from '../../components/Read.tsx'

export const head: HeadData = { title: 'Lists and conditions' }

interface Row {
  id: number
  name: string
  price: number
  note?: string | null
  tags: string[]
}

const NAMES = ['pen & "ink"', '<cup>', '', 'a name that is longer than most of them', 'é 😀']

export const loader = async ({ url }: { url: URL }) => {
  const rows = [...'.'.repeat(Number(url.searchParams.get('rows') ?? 5))].map(
    (_, i): Row => ({
      id: i,
      name: NAMES[i % NAMES.length] ?? '',
      price: i * 0.35 - 0.7,
      tags: i % 2 ? ['new', `no. ${i}`] : [],
      ...(i % 3 ? { note: i % 3 === 1 ? null : `<b>${i}</b>` } : {}),
    }),
  )
  return { rows, open: rows.length > 2 }
}

/** Every way a page has to write a value into its HTML: each has to give the same on both servers. */
export default function Page({ data }: PageProps<'/markup'>) {
  const { rows, open } = data
  const total = rows.reduce((sum, row) => sum + row.price, 0)
  return (
    <main class={`rows ${open ? 'open' : ''} n${rows.length}`} data-total={total}>
      <p title={`${rows.length} "rows" & ${total}`}>
        {`${rows.length} <rows>`} {total} {1e21} {-0} {0.1 + 0.2} {total / 0}
      </p>
      <Read rows={rows.length} />
      <ul>
        <For each={rows} fallback={<li>None</li>}>
          {(row, i) => (
            <li id={`r${row.id}`} class={row.note ? 'noted' : undefined} hidden={row.price < 0}>
              {i}: {row.name} {row.price} {row.note}
              {row.tags.map((tag) => (
                <i>{tag}</i>
              ))}
              {row.tags.length > 0 && <b>{row.tags}</b>}
              {row.tags.length && 'some'}
              {row.note ?? <u>no note</u>}
              {row.name || <s>no name</s>}
              {row.id % 2 ? <em>odd {row.id}</em> : `even & ${row.id}`}
            </li>
          )}
        </For>
      </ul>
      <Show when={open} fallback={<p>{'<closed>'}</p>}>
        <p>Open {rows.length}</p>
      </Show>
      <Show when={rows[1]} fallback="no second">
        {(row) => <p>{row.name}</p>}
      </Show>
      <ol>
        {rows.map((row, i) => {
          const name = row.name.toUpperCase()
          if (row.id === 1) return null
          if (row.id === 2) {
            const next = rows[i + 1]
            return next ? <li>before {next.name}</li> : 'the last'
          }
          return (
            <li>
              {name} {[i, true, null, <b>{i}</b>, 'x & y']}
            </li>
          )
        })}
      </ol>
      <Panel title="in an island">
        {rows.map((row) => (
          <span>{row.name}</span>
        ))}
        {open ? <p>{rows.length}</p> : 'closed & empty'}
        <Show when={!open}>
          <p>few</p>
        </Show>
      </Panel>
      <textarea aria-label="Markup">{`<b>${rows.length}</b>`}</textarea>
      {rows.map((row) => row.tags.map((tag) => `${tag},`))}
    </main>
  )
}
