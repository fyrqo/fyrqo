import { signal } from 'fyrqo'

export function Counter() {
  const count = signal(0)
  return (
    <button type="button" onClick={() => count.value++}>
      Clicked {count.value} times
    </button>
  )
}
