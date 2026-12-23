import { useCart } from '../cart.ts'

export function CartCount() {
  return <p>In the cart: {useCart().items.value.length}</p>
}
