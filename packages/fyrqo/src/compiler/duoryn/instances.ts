/**
 * Functions with type parameters. Each call says what they are there, and the program has one function for each such set
 * of types: `first<T>(items: T[])` becomes one for texts and one for orders.
 */
import type { Signature, Types } from '../targets/checker.ts'
import { instantiated, same, type Type } from '../targets/types.ts'

/** One function that a function with type parameters stands for. */
export interface Instance {
  /** The path of the function in the form. */
  readonly path: string
  /** What its parameters are, by the checker's number of each. */
  readonly given: ReadonlyMap<number, Type>
  /** The functions with type parameters that led to it, outermost first. */
  readonly around: readonly Instance[]
}

/** Whether two sets of types make the same function. What no target has a type for is refused in either. */
const alike = (a: Instance['given'], b: Instance['given']): boolean =>
  [...a].every(([id, type]) => {
    const other = b.get(id)
    return (
      other !== undefined && (same(type, other) || (type.is === 'unclear' && other.is === type.is))
    )
  })

/** Those of one module. */
export class Instances {
  private readonly all = new Map<string, Instance>()

  /**
   * The key of `path` with `types` for its `params`, or `undefined` for one that leads to ever more others, as
   * `f<T>` does that calls `f<T[]>`.
   */
  key(
    path: string,
    params: Signature['generic'],
    types: readonly Type[],
    from: Instance | undefined,
  ): string | undefined {
    const given = new Map<number, Type>()
    for (const [i, param] of params.entries()) {
      const type = types[i]
      if (param.is !== 'param' || !type) return undefined
      given.set(param.id, type)
    }
    for (const [key, one] of this.all) if (one.path === path && alike(one.given, given)) return key
    const around = from ? [...from.around, from] : []
    if (around.some((one) => one.path === path)) return undefined
    const key = `${path}\0${this.all.size}`
    this.all.set(key, { path, given, around })
    return key
  }

  at(key: string): Instance | undefined {
    return this.all.get(key)
  }
}

/** The path in the form of a function of a module: without what tells one of its instances from the others. */
export const pathIn = (key: string): string => key.replace(/\0.*$/s, '')

/** What an instance of a function takes and gives. */
export const instanceOf = (
  { params, gives }: Pick<Signature, 'params' | 'gives'>,
  { given }: Instance,
): Pick<Signature, 'params' | 'gives'> => {
  const known = new Map<Type, Type>()
  return {
    params: params.map((type) => instantiated(type, given, known)),
    gives: instantiated(gives, given, known),
  }
}

/** What the checker says of a file, for one instance of a function in it. */
export function typesFor(types: Types, instance: Instance | undefined): Types {
  if (!instance) return types
  const { given } = instance
  const known = new Map<Type, Type>()
  const of = (type: Type): Type => instantiated(type, given, known)
  const maybe = (type: Type | undefined): Type | undefined => type && of(type)
  return {
    ...types,
    at: (offset) => maybe(types.at(offset)),
    given: (offset) => types.given(offset)?.map(of),
    claimed: (offset) => {
      const claimed = types.claimed(offset)
      return claimed && { ...claimed, type: of(claimed.type) }
    },
    signature: (offset) => {
      const signature = types.signature(offset)
      return (
        signature && { ...signature, params: signature.params.map(of), gives: of(signature.gives) }
      )
    },
  }
}
