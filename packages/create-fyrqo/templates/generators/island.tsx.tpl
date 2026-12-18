import { signal } from 'fyrqo'

export function {{name}}() {
  const count = signal(0)
  return <button type="button" onClick={() => count.value++}>Count: {count.value}</button>
}
