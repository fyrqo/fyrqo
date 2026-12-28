/**
 * Fields of an object that are worked out when something reads them, for objects that are made for each request.
 *
 * `{ get url() { … } }` makes a function for each object. V8 puts such a getter among the objects that only a full
 * garbage collection looks at, and with it all that it refers to: on Node each request stayed in memory, and to copy
 * them stopped the server for longer than their answers took. Here all objects share their getters, which find what
 * they read under a key of the object. The fields are its own, so a copy (`{ ...ctx }`) has their values.
 * `scripts/getters.test.ts` finds a getter in an object literal.
 */

type Getters<Of, Fields> = { [Name in keyof Fields]: (of: Of) => Fields[Name] }
type Setters<Of, Fields> = { [Name in keyof Fields]?: (of: Of, value: Fields[Name]) => void }

/** The old way to say it takes half as long, as it reads no descriptor. All runtimes have it; types leave it out. */
const {
  __defineGetter__: old,
}: { valueOf(): object; __defineGetter__?(name: PropertyKey, get: () => unknown): void } =
  Object.prototype

/** Gives `into` a field that `get` reads, an own one as in a literal. */
export function defineGetter(into: object, name: PropertyKey, get: () => unknown): void {
  if (old) old.call(into, name, get)
  else Object.defineProperty(into, name, { configurable: true, enumerable: true, get })
}

/** Gives an object its late fields. `from`: what they are read from, or nothing for another object, also a copy. */
export interface LateFields<Of extends object, Fields extends object> {
  <Into extends object>(into: Into, of: Of): Into & Fields
  from(object: object): Of | undefined
}

/** Gives an object `getters`, each of which gets what `of` was for this object. */
export function readLate<Of extends object, Fields extends object>(
  getters: Getters<Of, Fields>,
  setters: Setters<Of, Fields> = {},
): LateFields<Of, Fields> {
  const key = Symbol('of')
  type Held = { [key]: Of }
  const holds = (object: object): object is Held => key in object
  const plain: [string, (this: Held) => unknown][] = []
  const settable: [string, PropertyDescriptor][] = []
  for (const name in getters) {
    const read = getters[name]
    const write = setters[name]
    const get = function (this: Held) {
      return read(this[key])
    }
    if (write)
      settable.push([
        name,
        {
          configurable: true,
          enumerable: true,
          get,
          set(this: Held, value: Fields[typeof name]) {
            write(this[key], value)
          },
        },
      ])
    else plain.push([name, get])
  }
  const give = <Into extends object>(into: Into, of: Of): Into & Fields => {
    // Not one that a copy has, or that shows in a log.
    Object.defineProperty(into, key, { value: of })
    for (const [name, get] of plain) defineGetter(into, name, get)
    for (const [name, both] of settable) Object.defineProperty(into, name, both)
    return into as Into & Fields
  }
  return Object.assign(give, {
    from: (object: object) => (holds(object) ? object[key] : undefined),
  })
}
