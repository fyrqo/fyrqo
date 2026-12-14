import { For, onMount, signal } from 'fyrqo'

interface Row {
  id: number
  label: string
  done: boolean
}

/** 1,000 keyed rows; the button marks every one done or not, so each row updates in place. */
export function Rows() {
  const rows = signal<Row[]>(
    Array.from({ length: 1000 }, (_, i) => ({ id: i, label: `Row ${i}`, done: false })),
  )
  onMount(() => {
    document.getElementById('rows')?.setAttribute('data-ready', '')
  })
  return (
    <section id="rows">
      <button
        type="button"
        id="toggle"
        onClick={() => (rows.value = rows.value.map((r) => ({ ...r, done: !r.done })))}
      >
        Toggle all
      </button>
      <ul>
        <For each={rows.value} key={(r) => r.id}>
          {(row) => <li class={row().done ? 'done' : 'open'}>{row().label}</li>}
        </For>
      </ul>
    </section>
  )
}
