/**
 * Sets a field of a plain object by a name that comes from data. An assignment to a name that the object has from
 * `Object.prototype` would do something else: `__proto__` sets the prototype, and `toString` throws where an app has
 * frozen it. Any other name is assigned, which is quicker.
 */
export function setField<T>(into: Record<string, T>, name: string, value: T): void {
  if (name in into)
    Object.defineProperty(into, name, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    })
  else into[name] = value
}
