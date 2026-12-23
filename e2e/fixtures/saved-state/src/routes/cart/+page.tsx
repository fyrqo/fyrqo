import { Cart } from '../../components/Cart.tsx'

export const head = { title: 'Cart' }

export default function CartPage() {
  return (
    <main>
      <Cart client:load />
    </main>
  )
}
