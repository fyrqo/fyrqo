import { signal } from 'fyrqo'

export function Filter() {
  const open = signal(true)
  return (
    <shop-filter
      fields={['name', 'total']}
      open={open.value}
      onClick={() => {
        open.value = !open.value
      }}
    />
  )
}
