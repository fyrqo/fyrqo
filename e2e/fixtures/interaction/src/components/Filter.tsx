import { For, onMount, signal } from 'fyrqo'

const ITEMS = Array.from({ length: 500 }, (_, i) => `item ${i} ${(i * 7919).toString(36)}`)

/** An input that filters 500 items as it is typed into. */
export function Filter() {
  const query = signal('')
  onMount(() => {
    document.getElementById('filter')?.setAttribute('data-ready', '')
  })
  return (
    <section id="filter">
      <input
        id="query"
        aria-label="Filter"
        value={query.value}
        onInput={(e) => (query.value = e.currentTarget.value)}
      />
      <ul>
        <For each={ITEMS.filter((item) => item.includes(query.value))}>
          {(item) => <li>{item}</li>}
        </For>
      </ul>
    </section>
  )
}
