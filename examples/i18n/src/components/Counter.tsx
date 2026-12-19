import { signal } from 'fyrqo'
import { plural } from 'fyrqo/i18n'
import { content } from '../content.ts'

const labels = [{ title: /* @i18n */ 'Team network' }] as const

/** An island with text: its catalog chunk loads with it, and a switch keeps its count. */
export function Counter(props: { start?: number }) {
  const count = signal(props.start ?? 0)
  const local = /* @i18n */ 'Membership'
  return (
    <div class="counter">
      <div class="labels">
        <span>{labels[0].title}</span>
        <span>{local}</span>
        <span>{content}</span>
      </div>
      <button type="button" onClick={() => count.value++}>
        Add one
      </button>
      <output aria-live="polite">
        {plural(count.value, { one: 'Clicked # time', other: 'Clicked # times' })}
      </output>
    </div>
  )
}
