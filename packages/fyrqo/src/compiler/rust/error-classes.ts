/**
 * The app's own classes of errors in Rust. A class is a function that gives an error with its fields and message, and
 * the program knows each class by a text of its own (`marks`), as nothing else is left of it when it runs.
 */
import { type AnyNode, asNode, asNodes } from '../ast.ts'
import { nameOf } from '../routes.ts'
import { MADE, ownErrorOf } from '../targets/error-classes.ts'
import type { PortableError } from '../targets/errors.ts'
import type { Binding, Scope } from './emit.ts'
import type { Decl, ModuleScan } from './module.ts'
import { ABOVE, CARRIES, type Failing } from './own-errors.ts'
import { type Exported, exported, importOf } from './reexports.ts'

/** A class of errors as its file has it. */
export interface ErrorClass {
  readonly above: string
  readonly label: string | undefined
  /** How many arguments it takes. `undefined`: it is made as the class above is. */
  readonly params: number | undefined
  readonly fields: readonly string[]
}

/** Declares the function of the class of errors `node`. `false`: it is none, or does more than that. */
export function declareError(scan: ModuleScan, node: AnyNode, refused: PortableError): boolean {
  const name = nameOf(node.id)
  const isError = !scan.locals.has('Error') && !importOf(scan, 'Error')
  const own = name ? ownErrorOf(structuredClone(node), isError, true) : undefined
  if (!name || !own) return false
  const { above, label, make, fields } = own
  if (make) {
    // The class above is known by its name in this file, of which each class has another.
    for (const one of asNodes(asNode(make.body)?.arguments)) {
      const callee = asNode(one.callee)
      if (callee?.name === ABOVE) callee.name = ABOVE + above
    }
    const params = asNodes(make.params).length
    const of = { name, path: name, hasThis: false, isClass: true } as const
    const made = { kind: 'fn', node: make, fn: make, async: false, params, of } as const
    scan.locals.set(name + MADE, { name: name + MADE, ...made })
  }
  const error: ErrorClass = { above, label, params: make?.params.length, fields }
  scan.locals.set(name, { name, kind: 'const', node, init: node, refused, error })
  return true
}

/** What is needed to know the class that another file has. */
export interface ErrorsOf {
  readonly resolve: (scan: ModuleScan, source: string) => ModuleScan | undefined
  /** Whether a class stays JavaScript. */
  readonly stays: (scan: ModuleScan, name: string) => boolean
  readonly bind: (scan: ModuleScan, decl: Decl) => Binding
}

/** The declaration of `name` of `scan`, in the file that has it. */
function declOf(scan: ModuleScan, name: string, { resolve }: ErrorsOf) {
  const from = importOf(scan, name)
  const target = from && resolve(scan, from.source)
  const found: Exported | undefined = scan.locals.has(name)
    ? { module: scan, local: name }
    : target && exported(target, from.imported, resolve)
  const decl = found?.module?.locals.get(found.local)
  return found?.module && decl ? { scan: found.module, decl } : undefined
}

/** What the class `decl` is to code that throws and tests its errors. `seen`: those that extend it. */
export function failingIn(
  scan: ModuleScan,
  decl: Decl,
  of: ErrorsOf,
  seen: readonly Decl[] = [],
): Failing | undefined {
  const { error, name } = decl
  if (!error || seen.includes(decl) || of.stays(scan, name)) return undefined
  const { above, label, params } = error
  const next = above === 'Error' ? undefined : declOf(scan, above, of)
  const over = next && failingIn(next.scan, next.decl, of, [...seen, decl])
  if (above !== 'Error' && !over) return undefined
  const own = scan.locals.get(name + MADE)
  const fn = own && of.bind(scan, own)
  return {
    label: label ?? over?.label ?? 'Error',
    marks: [`${scan.id}#${name}`, ...(over?.marks ?? [])],
    make: fn?.kind === 'fn' ? { path: fn.path, params: params ?? 0 } : over?.make,
  }
}

/** Lets the functions of the classes of `scan` make errors, and call the function of the class above. */
export function nameAbove(scan: ModuleScan, scope: Scope, of: ErrorsOf): void {
  for (const decl of scan.locals.values()) {
    if (!decl.error) continue
    scope.set(CARRIES, { kind: 'builtin', name: CARRIES })
    const { above } = decl.error
    const next = above === 'Error' ? undefined : declOf(scan, above, of)
    const make = next && failingIn(next.scan, next.decl, of)?.make
    if (make) scope.set(ABOVE + above, { kind: 'fn', async: false, ...make })
  }
}

/** The fields that the classes of errors known in `scan` set, which code reads of what it catches. */
export function errorFields(scan: ModuleScan, of: ErrorsOf): ReadonlySet<string> {
  const imported = scan.imports.flatMap(({ node }) => asNodes(node.specifiers))
  const waiting = [...scan.locals.keys(), ...imported.map((one) => nameOf(one.local) ?? '')].map(
    (name) => ({ scan, name }),
  )
  const seen = new Set<Decl>()
  for (const at of waiting) {
    const found = declOf(at.scan, at.name, of)
    if (!found?.decl.error || seen.has(found.decl)) continue
    seen.add(found.decl)
    waiting.push({ scan: found.scan, name: found.decl.error.above })
  }
  return new Set([...seen].flatMap((decl) => decl.error?.fields ?? []))
}
