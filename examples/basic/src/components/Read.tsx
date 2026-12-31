import { onMount, signal } from 'fyrqo'
import { follow } from '../title.ts'

/** Values that are written as functions, as code from other frameworks often has them. */
export function Read({ rows }: { rows: number }) {
  const ui = { rows: signal(rows), open: signal(rows > 2) }
  onMount(follow)
  return (
    <p class={() => (ui.open.value ? 'open' : undefined)} data-rows={() => ui.rows.value}>
      {() => ui.rows.value} rows{() => '.'}
      {() => {
        const more = ui.rows.value - 2
        if (more < 0) return null
        return ui.open.value ? <b title={() => `${more} "more"`}>{() => more}</b> : <i>few</i>
      }}
    </p>
  )
}
