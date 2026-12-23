import { type ParentProps, signal } from 'fyrqo'

/** Opens and closes content that the server rendered. The content stands between nodes of the panel's own. */
export function Panel(props: ParentProps<{ title: string }>) {
  const closed = signal(false)
  return (
    <>
      <h2>
        <button type="button" onClick={() => (closed.value = !closed.value)}>
          {closed.value ? 'Open' : 'Close'} {props.title}
        </button>
      </h2>
      {closed.value ? null : props.children}
      <hr />
    </>
  )
}

/** Its text goes where only text can be, so it is the same text in all three places. */
export function Note(props: { children: string }) {
  const lines = signal(2)
  return (
    <label title={props.children}>
      <button type="button" onClick={() => lines.value++}>
        Larger
      </button>
      <textarea rows={lines.value}>{props.children}</textarea>
      <span>{props.children}</span>
    </label>
  )
}
