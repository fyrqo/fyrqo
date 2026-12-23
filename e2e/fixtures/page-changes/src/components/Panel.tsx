import { type ParentProps, Show, signal } from 'fyrqo'

/** A panel that counts, and that can hide what the page put in it. */
export function Panel(props: ParentProps<{ title: string }>) {
  const count = signal(0)
  const open = signal(true)
  return (
    <section class="panel">
      <h2>{props.title}</h2>
      <button type="button" class="count" onClick={() => count.value++}>
        {count.value}
      </button>
      <button type="button" class="fold" onClick={() => (open.value = !open.value)}>
        {open.value ? 'Hide' : 'Show'}
      </button>
      <Show when={open.value}>{props.children}</Show>
    </section>
  )
}
