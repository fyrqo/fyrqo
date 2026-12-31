import { computed, For, onMount, type ReadonlySignal, Show, type Signal, signal } from 'fyrqo'
import { follow } from '../lib/title.ts'

interface Half {
  rows: ReadonlySignal<number>
  names: Signal<string[]>
  open: ReadonlySignal<boolean>
}

const twice = (rows: ReadonlySignal<number>) => rows.value * 2

/** Gets signals and shows them: by their value, and as they are. */
const Half = ({ rows, names, open }: Half) => (
  <ul hidden={open} title={`${rows.peek()} of ${names.value.length}`}>
    <For each={names.value}>{(name) => <li>{name}</li>}</For>
    <Show when={open.value} fallback={<li>closed</li>}>
      <li data-rows={rows}>
        {rows} {rows.value} {twice(rows)}
      </li>
    </Show>
  </ul>
)

/** Values that are written as functions, as code from other frameworks often has them, and signals in an object. */
export function Read({ rows }: { rows: number }) {
  const ui = { rows: signal(rows), open: signal(rows > 2), steps: [signal(1), signal(rows)] }
  const names = signal(['a', '<b>'].slice(0, rows))
  const open = computed(() => ui.open.value)
  const later = () => {
    const step = signal(rows + 1)
    return step
  }
  const either = open.value ? names : later()
  onMount(follow)
  return (
    <section>
      <p class={() => (ui.open.value ? 'open' : undefined)} data-rows={() => ui.rows.value}>
        {() => ui.rows.value} rows{() => '.'} {ui.steps.map((step) => step.value).join()} {either}{' '}
        {later().peek()}
        {() => {
          const more = ui.rows.value - 2
          if (more < 0) return null
          return ui.open.value ? <b title={() => `${more} "more"`}>{() => more}</b> : <i>few</i>
        }}
      </p>
      <Half rows={ui.rows} names={names} open={open} />
    </section>
  )
}
