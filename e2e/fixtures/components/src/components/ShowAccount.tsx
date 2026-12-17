import { onMount, Show, signal } from 'fyrqo'

/** Finding 73: `<Show>` with a function of the value, changed straight from one account to another. */
export function ShowAccount() {
  const user = signal<{ name: string } | null>({ name: 'Ada' })
  const shown = signal(false)
  const count = signal(0)
  const chosen = signal('')
  onMount(() => {
    document.getElementById('show')?.setAttribute('data-ready', '')
  })
  return (
    <section id="show">
      <Show when={user.value} fallback="guest">
        {(u) => (
          <button type="button" class="account" onClick={() => (chosen.value = u.name)}>
            {u.name}
          </button>
        )}
      </Show>
      <button type="button" class="bea" onClick={() => (user.value = { name: 'Bea' })}>
        Switch to Bea
      </button>
      <button
        class="stats"
        type="button"
        onClick={() => {
          shown.value = true
          count.value = 4
        }}
      >
        Stats
      </button>
      <Show when={shown.value}>
        <app-stat value={count.value} />
      </Show>
      <output>{chosen.value}</output>
    </section>
  )
}
