/** Tells the program in Duoryn beside this process what constants of the app are. */
import { renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { DUORYN_GIVEN } from '#config/defaults-duoryn'
import { GIVEN_KEY } from '#config/keys-server'

/** Whether JSON says all of `value`. An object of a class, one that works a field out, and `NaN` are more than that. */
function isPlain(value: unknown, around: readonly unknown[] = []): boolean {
  if (value === null || /^(string|boolean|bigint)$/.test(typeof value)) return true
  if (typeof value === 'number') return Number.isFinite(value) && !Object.is(value, -0)
  if (typeof value !== 'object' || around.includes(value)) return false
  const inside = [...around, value]
  const fields = Object.getOwnPropertyDescriptors(value)
  if (Array.isArray(value))
    return Object.keys(value).length === value.length && value.every((one) => isPlain(one, inside))
  const kind: unknown = Object.getPrototypeOf(value)
  return (
    (kind === Object.prototype || kind === null) &&
    Object.values(fields).every(
      (field) => 'value' in field && (field.value === undefined || isPlain(field.value, inside)),
    )
  )
}

/** What the app says of its constants, as JSON. One that JSON can't say is left out. */
export function givenText(): string | undefined {
  const said: unknown = Reflect.get(globalThis, GIVEN_KEY)
  if (!(said instanceof Map)) return undefined
  const values: [string, unknown][] = []
  for (const [name, read] of said) {
    try {
      const value: unknown = read()
      if (isPlain(value)) values.push([String(name), value])
    } catch {
      // A field of what is not there. The JavaScript answers who reads it, with the error that it is.
    }
  }
  return JSON.stringify(Object.fromEntries(values), (_, value: unknown) =>
    typeof value === 'bigint' ? String(value) : value,
  )
}

/** Puts it into `folder`, where the program looks when it starts: each process of the app may be the first. */
export function tellGiven(folder: string): void {
  const text = givenText()
  if (text === undefined) return
  const own = join(folder, `${DUORYN_GIVEN}.${process.pid}`)
  writeFileSync(own, text, { mode: 0o600 })
  renameSync(own, join(folder, DUORYN_GIVEN))
}
