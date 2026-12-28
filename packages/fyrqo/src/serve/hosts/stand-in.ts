/**
 * What the late classes of the Node host share (`late-request.ts`, `text-response.ts`): an object that stands for one of
 * Node's own has all of its fields and methods, and is an instance of its class.
 */

/** Gives `late` what `native` has and it has not: each is read from, or called on, what `made` gives for the object. */
export function standIn(late: object, native: object, made: (of: unknown) => object): void {
  for (const name of Reflect.ownKeys(native)) {
    if (name === 'constructor' || Object.hasOwn(late, name)) continue
    const { get, value } = Object.getOwnPropertyDescriptor(native, name) ?? {}
    const field = { configurable: true, enumerable: true }
    if (get)
      Object.defineProperty(late, name, {
        ...field,
        get() {
          return Reflect.get(made(this), name)
        },
      })
    else if (typeof value === 'function')
      Object.defineProperty(late, name, {
        ...field,
        writable: true,
        value(...args: unknown[]) {
          const own = made(this)
          // Its own: the class of the object may have another than `native`.
          return Reflect.apply(Reflect.get(own, name), own, args)
        },
      })
  }
  // An app sees the class that it knows.
  Reflect.deleteProperty(late, 'constructor')
  Object.setPrototypeOf(late, native)
}
