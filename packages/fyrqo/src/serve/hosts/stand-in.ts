/**
 * What the late classes of the hosts share (`late-request.ts`, `text-response.ts`, `late-headers.ts`): an object that
 * stands for one of the host's own has all of its fields and methods, and is an instance of its class.
 */

/**
 * Gives `late` what `native` has and it has not: each is read from, or called on, what `made` gives for the object. So are
 * the fields of `one`, an object of the host's: Deno's functions read those of what they get (`Symbol(header list)`).
 */
export function standIn(
  late: object,
  native: object,
  made: (of: unknown) => object,
  one: object = {},
): void {
  for (const name of Reflect.ownKeys(one))
    Object.defineProperty(late, name, {
      configurable: true,
      get() {
        return Reflect.get(made(this), name)
      },
      set(value: unknown) {
        Reflect.set(made(this), name, value)
      },
    })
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
