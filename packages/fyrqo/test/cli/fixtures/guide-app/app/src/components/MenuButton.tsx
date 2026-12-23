import { signal } from 'fyrqo'

export function MenuButton() {
  const open = signal(false)
  return (
    <button type="button" aria-expanded={open.value} onClick={() => (open.value = !open.value)}>
      Menu
    </button>
  )
}
