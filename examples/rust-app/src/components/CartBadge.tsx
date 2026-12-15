import { useStore } from 'fyrqo/store'
import { cartStore } from '../stores/cart.ts'
import { visitsStore } from '../stores/visits.ts'

/** An island: it starts from the state the server handed over (`fyrqo-state`), on either runtime. */
export function CartBadge() {
  const cart = useStore(cartStore)
  const visits = useStore(visitsStore)
  return (
    <section class="cart">
      <button type="button" onClick={() => cart.clear()} disabled={cart.empty}>
        {cart.count.value} in the cart · clear
      </button>
      <ul>
        {cart.items.value.map((i) => (
          <li>
            {i.name} × {i.qty}
          </li>
        ))}
      </ul>
      <p>
        {cart.note.value} · {visits.views.value} views
      </p>
    </section>
  )
}
