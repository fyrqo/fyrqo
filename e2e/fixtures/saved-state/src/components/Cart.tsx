import { onMount } from 'fyrqo'
import { useStore } from 'fyrqo/store'
import { cart } from '../stores.ts'

export function Cart() {
  const store = useStore(cart)
  let button: HTMLButtonElement | undefined
  onMount(() => button?.setAttribute('data-ready', ''))
  return (
    <button type="button" ref={(el) => (button = el)} onClick={store.add}>
      {store.items.value.length}
    </button>
  )
}
