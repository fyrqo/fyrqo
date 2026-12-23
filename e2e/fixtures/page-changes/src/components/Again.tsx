import { refresh } from 'fyrqo/navigation'

/** Asks for the page again. */
export function Again() {
  return (
    <button type="button" id="again" onClick={() => refresh()}>
      Look again
    </button>
  )
}
