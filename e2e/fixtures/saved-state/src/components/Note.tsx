import { useStore } from 'fyrqo/store'
import { note } from '../stores.ts'

export function Note() {
  const store = useStore(note)
  return (
    <form data-ready={store.$hydrated.value ? '' : undefined}>
      <textarea
        aria-label="Note"
        value={store.text.value}
        onInput={(e) => (store.text.value = e.currentTarget.value)}
      />
      <button type="button" disabled={!store.$canUndo.value} onClick={store.$undo}>
        Undo
      </button>
    </form>
  )
}
