import { For, onMount, signal } from 'fyrqo'

interface Row {
  id: string
  name: string
}

/**
 * Finding 74: a keyed `<For>`. A row's buttons read the row's current position (`index()`), also from a click
 * acted on later. In a draft, Enter refetches the list (new objects, the same keys, one changed name) and
 * ArrowUp adds a row before the others, without the focus leaving the draft.
 */
export function KeyedRows() {
  const rows = signal<Row[]>([
    { id: 'a', name: 'A' },
    { id: 'b', name: 'B' },
  ])
  const picked = signal('')
  let later: (() => void) | undefined
  const pick = (i: number): void => {
    picked.value = rows.value[i]?.id ?? '-'
  }
  onMount(() => {
    document.getElementById('rows')?.setAttribute('data-ready', '')
  })
  return (
    <section id="rows">
      <ul>
        <For each={rows.value} key={(r) => r.id}>
          {(row, i) => (
            <li>
              <button type="button" class="pick" onClick={() => pick(i())}>
                {row().name}
                {i()}
              </button>
              <button
                type="button"
                class="later"
                onClick={() => {
                  later = () => pick(i())
                }}
              >
                later
              </button>
              <input
                class="draft"
                aria-label={`Draft ${row().id}`}
                onKeyDown={(e) => {
                  if (e.key === 'Enter')
                    rows.value = rows.value.map((r) => ({
                      ...r,
                      name: r.id === 'b' ? 'Bea' : r.name,
                    }))
                  if (e.key === 'ArrowUp') rows.value = [{ id: 'c', name: 'C' }, ...rows.value]
                }}
              />
            </li>
          )}
        </For>
      </ul>
      <button type="button" class="swap" onClick={() => (rows.value = [...rows.value].reverse())}>
        Swap
      </button>
      <button
        type="button"
        class="remove"
        onClick={() => (rows.value = rows.value.filter((r) => r.id !== 'a'))}
      >
        Remove A
      </button>
      <button type="button" class="run" onClick={() => later?.()}>
        Run the later click
      </button>
      <output>{picked.value}</output>
    </section>
  )
}
