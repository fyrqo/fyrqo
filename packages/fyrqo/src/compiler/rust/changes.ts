/**
 * Changes of a list or an object that nobody but its own variable has, as Rust: `rows.push(row)`, `sums[kind] = 1`. What
 * is put in is worked out before the variable is borrowed to change it (`js/changes.rs`).
 */
import type { Step, Value } from '../targets/form.ts'
import type { Key } from '../targets/view.ts'
import { V } from './numbers.ts'
import { array, iterable, NotInRust, type Of, refer, rust, rustStr, taking } from './print.ts'

const CHANGES = 'fyrqo::js::changes'

/** The keys that lead to a part, each with the variable that it is worked out in. */
function ways(through: readonly Key[], at: number): { lets: string; keys: string[] } {
  const lets: string[] = []
  const keys = through.map((key, i) => {
    if (typeof key === 'string') return `${CHANGES}::At::Name(${rustStr(key)})`
    if (!('op' in key)) throw new NotInRust('view', at)
    lets.push(`let __at${i} = ${rust(key)};`)
    return `${CHANGES}::At::Key(&__at${i})`
  })
  return { lets: lets.join(' '), keys }
}

/** The `&mut Value` of the part that `keys` lead to. */
const partOf = (name: string, keys: readonly string[]): string =>
  keys.reduce((on, key) => `${CHANGES}::part(${on}, ${key})?`, `&mut ${name}`)

const named = (step: { place: Extract<Step, { op: 'set' }>['place']; at: number }): string => {
  if (step.place.is !== 'variable') throw new NotInRust('set', step.at)
  return step.place.name
}

/** `sums[kind] = 1`, `order.address.city ??= city`, and `byKind[kind].push(row)` where the step `adds` something. */
export function setPart(of: Extract<Step, { op: 'set' }>, key: Key): string {
  const name = named(of)
  const { lets, keys } = ways([...(of.through ?? []), key], of.at)
  const [last = ''] = keys.slice(-1)
  const on = partOf(name, keys.slice(0, -1))
  const value = `let __new = ${rust(of.value)};`
  if (of.adds) return `{ ${lets} ${value} ${CHANGES}::push(${partOf(name, keys)}, __new)?; }`
  const change = `${value} ${CHANGES}::set(${on}, ${last}, __new)?;`
  if (of.operator !== '??') return `{ ${lets} ${change} }`
  const now = keys.reduce((from, one) => `${from}.read_at(&${one}.value())?`, name)
  return `{ ${lets} if ${now}.is_nullish() { ${change} } }`
}

/** `delete sums[kind]` */
export function dropPart(of: Extract<Step, { op: 'drop' }>): string {
  const { lets, keys } = ways([...(of.through ?? []), of.key], of.at)
  const [last = ''] = keys.slice(-1)
  return `{ ${lets} ${CHANGES}::remove(${partOf(named(of), keys.slice(0, -1))}, ${last})?; }`
}

/** The code that takes items out of the list `name` and puts others in their place. */
export function spliced(name: string, { from, skip, items }: Of<'spliced'>): string {
  const gone = skip ? `let __skip = ${rust(skip)};` : ''
  return `{ let __from = ${rust(from)}; ${gone} let __more = ${array(items)}; ${CHANGES}::splice(&mut ${name}, &__from, ${skip ? 'Some(&__skip)' : 'None'}, &__more)?; }`
}

/**
 * `list = value` where `value` is the list itself with a change: that is done in the list, without a copy of it.
 * `undefined` for any other value. `isIt`: whether a value is what the variable holds.
 */
export function changedHere(
  name: string,
  value: Value,
  isIt: (value: Value) => boolean,
): string | undefined {
  switch (value.op) {
    case 'list': {
      const { items } = value
      const [first, last] = [items[0], items.at(-1)]
      if (items.length < 2) return undefined
      if (first?.spread && isIt(first.value)) {
        const [only, more] = items.slice(1)
        if (only && !only.spread && !more)
          return `{ let __new = ${rust(only.value)}; ${CHANGES}::push(&mut ${name}, __new)?; }`
        const all = only?.spread && !more ? iterable(rust(only.value)) : array(items.slice(1))
        return `{ let __more = ${all}; ${CHANGES}::push_all(&mut ${name}, &__more)?; }`
      }
      if (last?.spread && isIt(last.value))
        return `{ let __more = ${array(items.slice(0, -1))}; ${CHANGES}::unshift(&mut ${name}, &__more)?; }`
      return undefined
    }
    case 'method': {
      if (!isIt(value.on.value)) return undefined
      if (value.name === 'reverse') return `${CHANGES}::reverse(&mut ${name})?;`
      const [from, to] = value.args
      if (value.name !== 'slice' || !value.on.sure || from?.op !== 'number') return undefined
      if (from.value === 1 && !to) return `${CHANGES}::shift(&mut ${name})?;`
      const isLast = from.value === 0 && to?.op === 'number' && to.value === -1
      return isLast ? `${CHANGES}::pop(&mut ${name})?;` : undefined
    }
    case 'spliced':
      return isIt(value.of) ? spliced(name, value) : undefined
    default:
      return undefined
  }
}

/** `[...list].sort((a, b) => a.price - b.price)`: each item with what it is ordered by, worked out once. */
export function sort({ of, keys, at }: Of<'sort'>): string {
  if (!keys) throw new NotInRust('sort', at)
  if (keys === 'text') return `${CHANGES}::sorted_by_text(${refer(of)})?`
  const by = keys.map(
    ({ item, takes, value }) => `{ let ${item} = __one.clone(); ${taking(takes)} ${rust(value)} }`,
  )
  const ways = keys.map(
    ({ descending, compared }) =>
      `${CHANGES}::Way { descending: ${descending}, compared: ${compared} }`,
  )
  const turned = keys.at(-1)?.turned ?? false
  return `{ let (__all, __none) = ${CHANGES}::to_sort(${refer(of)})?; let mut __keyed: Vec<([${V}; ${keys.length}], ${V})> = Vec::with_capacity(__all.len()); for __one in __all { let __keys = [${by.join(', ')}]; __keyed.push((__keys, __one)); } ${CHANGES}::sorted(__keyed, [${ways.join(', ')}], ${turned}, __none) }`
}
