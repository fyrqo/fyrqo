import { signal } from 'fyrqo'
import { plural } from 'fyrqo/i18n'

/** An island with text: its catalog chunk loads with it, and a switch keeps its count. */
export function Counter(props: { start?: number }) {
  const count = signal(props.start ?? 0)
  return (
    <div class="counter">
      <button type="button" onClick={() => count.value++}>
        Add one
      </button>
      <output aria-live="polite">
        {plural(count.value, { one: 'Clicked # time', other: 'Clicked # times' })}
      </output>
    </div>
  )
}
