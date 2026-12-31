/**
 * Constants that only JavaScript can work out, such as the data of a package. A server in Duoryn has the app's
 * JavaScript beside it, which says once, before the program starts, what they are. A value that is not of its type, or that
 * JSON has no text for, is missing then, and the JavaScript answers the routes that read it (`HALF`).
 */
import { DUORYN_BEHIND, DUORYN_GIVEN } from '#config/defaults-duoryn'
import type { Types } from '../targets/checker.ts'
import { holdsFunction, missing, type Type, unknownIn } from '../targets/types.ts'
import { type Change, mayChange, mayChangeField } from './changes.ts'
import type { Held } from './held.ts'
import { isFound, linkOf } from './links.ts'
import type { Typed } from './module.ts'
import { named, text } from './names.ts'
import type { Unit } from './unit.ts'

/** A constant at the top of a file, or what the file takes from a package, or a field in it. */
export interface GivenConstant {
  readonly file: string
  readonly name: string
  readonly fields: readonly string[]
  /** Its name in the program. */
  readonly own: string
}

/** The constant in the program with all that the JavaScript gave. */
export const GIVEN = 'GIVEN'

/** Its text, when something reads it. */
export const givenCode = (given: readonly GivenConstant[]): string =>
  given.length
    ? `private const ${GIVEN}: Json uses env, files = givenBeside(environment("${DUORYN_BEHIND}").getOr("") + "/${DUORYN_GIVEN}")\n`
    : ''

/** The type of the constant `name` of `unit`. */
export const typeOfConstant = (unit: Unit, name: string): Type | undefined => {
  const { constants, imports } = unit.source.scan
  const at = (constants.get(name) ?? imports.get(name))?.at
  return at === undefined ? undefined : unit.types.at(at)
}

/** Where a change in `files` that `counts` for the constant `name` of `unit` is. `isIt`: it names the constant. */
export function changedIn(
  files: readonly Typed[],
  unit: Unit,
  name: string,
  counts: (change: Change, types: Types, isIt: boolean) => boolean,
): { readonly source: Typed[0]; readonly line: number } | undefined {
  for (const [source, types] of files) {
    const change = source.changes.places.find((place) => {
      const link = place.name === undefined ? undefined : linkOf(source, place.name)
      const isIt =
        link && isFound(link)
          ? link.in === unit.source && link.name === name
          : source === unit.source && place.name === name
      return counts(place, types, isIt)
    })
    if (change) return { source, line: source.text.slice(0, change.at).split('\n').length }
  }
  return undefined
}

/** Which constants of an app the JavaScript may give. */
export class MayGive {
  /** The constants that something reads as given, by their path. */
  readonly read = new Set<string>()
  private readonly known = new Map<string, boolean>()

  constructor(
    private readonly files: readonly Typed[],
    private readonly held: Held,
  ) {}

  /** Whether the constant `name` of `unit`, or what is at `fields` of it, stays the `type` that it is at the start. */
  has(unit: Unit, name: string, fields: readonly string[], type: Type): boolean {
    const path = [unit.path(name), ...fields].join('\0')
    const known = this.known.get(path)
    if (known !== undefined) return known
    const counts = (change: Change, types: Types, isIt: boolean): boolean =>
      fields.length
        ? mayChangeField(change, types, { fields, type }, isIt)
        : mayChange(change, types, type, isIt, this.held.has(unit.source, name))
    const is = !changedIn(this.files, unit, name, counts)
    this.known.set(path, is)
    return is
  }
}

/** Whether JSON can say what a value of this type is. That of a `bigint` is given as its digits. */
export const isData = (type: Type): boolean =>
  /^(text|number|big|flag|mixed|list|record|table|maybe)$/.test(type.is) &&
  missing(type) !== 'either' &&
  !holdsFunction(type) &&
  !unknownIn(type)

/** The constants of a module that the JavaScript gives. */
export class Givens {
  readonly all: GivenConstant[] = []
  readonly code: string[] = []
  private readonly names = new Map<string, string>()

  constructor(private readonly taken: Set<string>) {}

  /**
   * The name of the constant for `fields` of the constant `name` of `unit`, as the place that reads it takes it for a
   * `type`. `picker`: what makes one of JSON.
   */
  name(
    unit: Unit,
    { name, fields }: Pick<GivenConstant, 'name' | 'fields'>,
    type: Type,
    code: { readonly type: (type: Type) => string; readonly picker: (type: Type) => string },
    needs: string,
  ): string {
    const of = code.type(type)
    const key = [unit.path(name), ...fields, of, missing(type) ?? ''].join('\0')
    const known = this.names.get(key)
    if (known) return known
    const own = named('g_', [name, ...fields].join('_'), this.taken)
    this.names.set(key, own)
    const at = text(String(this.all.length))
    this.all.push({ file: unit.source.file, name, fields, own })
    this.code.push(
      `private const ${own}: Result<${of}> uses ${needs} = ${code.picker(type)}(match ${GIVEN} { Fields(_n, _v) { fieldOf(_n, _v, ${at}) } else { Json.Missing } })`,
    )
    return own
  }
}
