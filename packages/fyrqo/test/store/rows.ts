/** Small rows, and what the tests of `reactive` state read of them. */
let n = 0
/** A store id of its own per test. */
export const uid = (name: string): string => `reactive-${name}-${n++}`

export interface Row {
  text: string
  qty: number
}
export const row = (text: string, qty = 1): Row => ({ text, qty })
/** The rows as text: `a1,b2`. */
export const texts = (rows: Iterable<Row>): string =>
  [...rows].map((r) => `${r.text}${r.qty}`).join()
/** Item `i` of a list that has one. */
export const at = <T>(list: ArrayLike<T>, i: number): T => {
  const item = list[i]
  if (item === undefined) throw new Error(`no item ${i}`)
  return item
}
