import { useStore } from 'fyrqo/store'
import { theme } from '../prefs.ts'
import { basketStore } from '../stores/basket.ts'
import { seenStore } from '../stores/seen.ts'

/** An island, so what the stores hold is handed to the browser inside the page. */
export function Basket() {
  const basket = useStore(basketStore)
  const seen = useStore(seenStore)
  return (
    <button
      type="button"
      aria-pressed={theme.value === 'dark'}
      onClick={() => (theme.value = 'dark')}
    >
      {basket.names.value.join(' ')} {seen.last.value}
    </button>
  )
}
