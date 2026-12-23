import { type ParentProps, Show, signal } from 'fyrqo'

export function Panel(props: ParentProps<{ open: boolean }>) {
  const open = signal(props.open)
  return (
    <section>
      <button type="button" onClick={() => (open.value = !open.value)}>
        {open.value ? 'Close' : 'Open'}
      </button>
      <Show when={open.value}>
        <div>{props.children}</div>
      </Show>
    </section>
  )
}
