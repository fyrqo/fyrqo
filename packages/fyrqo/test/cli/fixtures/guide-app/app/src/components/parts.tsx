/** The islands and parts of a page that excerpts show in their markup. */
import { signal } from 'fyrqo'
import type { Item } from '../stores/cart.ts'

export function Search() {
  const query = signal('')
  return <input type="search" value={query.value} onInput={(e) => (query.value = e.currentTarget.value)} />
}

export function Chart() {
  const zoom = signal(1)
  return <button type="button" onClick={() => zoom.value++}>Zoom {zoom.value}</button>
}

export function Checkout() {
  const open = signal(false)
  return <button type="button" onClick={() => (open.value = true)}>Pay</button>
}

export function CartList(props: { items: Item[] }) {
  return <ul>{props.items.map((item) => <li>{item.name}</li>)}</ul>
}

export function SalesChart() {
  return <svg viewBox="0 0 10 10" role="img" aria-label="Sales" />
}

export function OrderForm(props: { order: { id: number; total: number } }) {
  return <output>{props.order.total}</output>
}
