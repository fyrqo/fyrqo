/**
 * Where the value of a name of the app is while the program runs, and the Rust that reads it. Code that has to know
 * whether a name is a variable asks for that here, and never looks at the Rust.
 */

import type { Place, Value } from '../targets/form.ts'
import type { Node, Scope } from './emit.ts'
import type { Kept } from './loop-reads.ts'
import { namesIn } from './nodes.ts'

/**
 * What the compiler puts behind a name of the app where that makes one more name in the same place, and where a name of
 * the app has the same in it.
 */
export const OWN = {
  /** The function that starts a `let` of a module. */
  start: { text: '_init', inName: /_(?=init$)/g },
  /** The function with what an island renders. */
  body: { text: '__body', inName: /_(?=_body$)/g },
  /** What comes between the name of a store and that of a part of it. */
  part: { text: '__', inName: /_(?=_)/g },
} as const

/**
 * A name of the app with the letters that Rust has. No two names become the same one: `_0` always begins something that
 * is written here. `_0d` is a `$`, `_0x301_` a letter that Rust does not have or does not tell from another one. Before
 * anything else the `0` only says that the `_` is the app's own: `_0` becomes `_00`, and `_init` `_0init` where `own` is
 * put behind names. The compiler begins every name with a mark of its own, so none is a word of Rust.
 */
export function rustName(name: string, own?: { readonly inName: RegExp }): string {
  const marked = name.replace(/_(?=0)/g, '_0')
  // Names that only differ in how a letter is put together (`é`) are one name to Rust: those in another form than its
  // own are written in ASCII.
  const others = name === name.normalize('NFC') ? /[^$\p{XID_Continue}]/gu : /[^$\w]/gu
  return (own ? marked.replace(own.inName, '_0') : marked)
    .replace(others, (letter) => `_0x${letter.codePointAt(0)?.toString(16)}_`)
    .replaceAll('$', '_0d')
}

export const ident = (name: string): string => `v_${rustName(name)}`

export const variable = (name: string, lent = false) =>
  ({ is: 'variable', name, ...(lent ? { lent } : {}) }) as const

/** The Rust that reads what is held there. */
export function reading(place: Place): string {
  switch (place.is) {
    case 'variable':
      return place.name
    case 'text':
      return `${place.name}.value()`
    case 'number':
      return `fyrqo::Value::Number(${place.name})`
    case 'constant':
      return `${place.path}(${place.kept === 'localized' ? '&r' : ''})?`
    case 'module':
      return `${place.name}.get(${place.start})`
  }
}

/** The local variable, which code that runs apart gets a clone of. What a module has can be read by any code. */
export const localOf = (place: Place): string | undefined =>
  place.is === 'constant' || place.is === 'module' ? undefined : place.name

export const isLocalized = (place: Place): boolean =>
  place.is === 'constant' && place.kept === 'localized'

/** Whether `value` is a helper that has what another variable keeps. */
export const isLent = (value: Value): value is Value & { op: 'helper' } =>
  value.op === 'helper' && value.lent === true && !value.last

/** Whether what is read there is borrowed from what holds it. */
export const isBorrowed = (place: Place): boolean =>
  place.is === 'text' ||
  (place.is === 'constant' && place.kept === 'shared') ||
  (place.is === 'variable' && place.lent === true)

/** The variable for what a loop has found out about the value that `name` holds: see `loop-reads.ts`. */
export function keptOf(as: Kept, name: string, scope: Scope): string | undefined {
  const b = scope.get(`\0${as}:${name}`)
  return b?.kind === 'kept' && b.of === scope.get(name) ? b.variable : undefined
}

/**
 * Clones the locals a closure body uses, so the closure can own them. `lent`: the first statements of the body, for those
 * that its code takes for borrowed.
 */
export function captures(
  nodes: (Node | null | undefined)[],
  scope: Scope,
): { own: string; lent: string } {
  const names = new Set<string>()
  for (const n of nodes) if (n) namesIn(n, names)
  const taken: string[] = []
  const lent: string[] = []
  for (const name of names) {
    const b = scope.get(name)
    // Module constants and image imports are calls, not locals: nothing to capture.
    const local = b?.kind === 'value' ? localOf(b.at) : undefined
    if (local !== undefined) taken.push(local)
    if (b?.kind === 'value' && b.at.is === 'variable' && b.at.lent) lent.push(b.at.name)
    if (b?.kind === 'value' && b.found?.at) taken.push(b.found.at)
    if (b?.kind === 'signal' || b?.kind === 'accessor' || b?.kind === 'store')
      taken.push(b.variable)
    if (b?.kind === 'collection' && !b.shared) taken.push(b.variable)
    // The context may have two names.
    if (b?.kind === 'ctx' && !taken.includes(b.variable)) taken.push(b.variable)
  }
  return {
    own: taken.map((name) => `let ${name} = ${name}.clone();`).join(''),
    lent: lent.map((name) => `let ${name} = &${name};`).join(''),
  }
}
