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

/** A class of the host's, by its name on `globalThis`. */
type HostClass = new (...given: never[]) => object

/**
 * Puts a function in the place of the host's class `name`: `new` calls `make`, and a class that extends it gets the
 * host's own, whose arguments `given` may change. Called before the app's modules load. To an app nothing else differs.
 */
export function takePlace(
  name: 'Headers' | 'Request',
  native: HostClass,
  make: (given: unknown[]) => object,
  given: (args: unknown[]) => unknown[] = (args) => args,
): void {
  // A function and no `Proxy`, as for `Response` (`#config/made`).
  function Late(...args: unknown[]): unknown {
    if (new.target === undefined) throw new TypeError(`${name} is a class: call it with 'new'`)
    return new.target === Late ? make(args) : Reflect.construct(native, given(args), new.target)
  }
  Object.setPrototypeOf(Late, native)
  Object.defineProperties(Late, {
    prototype: { value: native.prototype },
    name: { value: name, configurable: true },
  })
  const own = { writable: true, configurable: true, value: Late }
  Object.defineProperty(native.prototype, 'constructor', own)
  Object.defineProperty(globalThis, name, own)
}
