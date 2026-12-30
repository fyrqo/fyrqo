/** Functions of the app where a value is wanted: given, called through a name, and called by their own. */
import type { PortableError } from '../targets/errors.ts'
import { missing, nothing, present, same, type Type, typeText } from '../targets/types.ts'
import { recordsIn } from './carried.ts'
import { type Code, NOTHING } from './code.ts'
import { contextGiven, told } from './contexts.ts'
import { holdsRecord, made } from './origin.ts'
import type { Printer } from './print.ts'
import { DUORYN, shared } from './rules.ts'
import { passed } from './speech.ts'
import type { Of } from './values.ts'

/** A function where a value of the type `want` is wanted. */
export function lifted(
  p: Printer,
  value: Of<'function'>,
  want: Type | undefined,
  { name: own, aside }: { name?: string; aside?: (error: PortableError) => void } = {},
): Code {
  const { fn, error, named, field, at } = value
  // Without a type for the object around it, TypeScript has worked one out for the field.
  const wanted = want ?? (field === undefined ? undefined : p.around.types.at(field))
  const says = wanted && present(wanted)
  const type = says?.is === 'function' && value.rests ? (says.rests ?? says) : says
  if (type?.is !== 'function') {
    if (error) throw error
    return p.refuse(DUORYN.functionType(), at)
  }
  if (type.closed) return { code: 'false', type }
  if (!fn) {
    // One that gives nothing is there for the browser, and JavaScript answers the request when the server calls it.
    if (error && aside) aside(error)
    else if (error && (named || type.gives.is !== 'nothing')) throw error
    return { code: p.half(type), type }
  }
  // JavaScript may have to run all of the code around it once more, and nobody knows how often it runs.
  if (p.around.outside?.actsIn(fn.body)) p.refuse(DUORYN.functionActs(), at)
  const { code, aside: why } = p.lift(fn, type, own)
  if (why && aside) aside(why)
  else if (why && type.gives.is !== 'nothing') throw why
  return { code, type }
}

export function apply(p: Printer, { fn, args, loose, why, at }: Of<'apply'>): Code {
  if (fn.op === 'name' && fn.place.is === 'variable') p.calls(fn.place.name)
  const { code, type } = p.value(fn)
  if (type.is !== 'function')
    return p.refuse(type.is === 'unclear' ? DUORYN.type(type.what) : shared(why), at)
  if (type.closed || (!loose && args.length > type.params.length))
    return p.refuse(DUORYN.functionType(), at)
  const given = type.params.map((of, i) => {
    const arg = args[i]
    return p.fit(arg ? p.value(arg, of) : { code: NOTHING, type: nothing('undefined') }, of)
  })
  const { self } = p
  const isSelf =
    fn.op === 'name' && self !== undefined && 'name' in fn.place && fn.place.name === self.name
  if (isSelf && p.tries) p.refuse(DUORYN.triedRecursion(), at)
  if (isSelf) return { code: p.risky(p.again(given)), type: type.gives }
  return { code: p.risky(`${code}(${given.join(', ')})`), type: type.gives }
}

export function call(p: Printer, { to, args, at, context }: Of<'call'>): Code {
  const called = p.around.called(to, at)
  const { name, params, gives, throws, own, loose, speaks, tells } = called
  // What a function gives is made of its arguments, of constants and of what it makes itself.
  let isMade = !loose
  const given = params.map((type, i) => {
    const arg = args[i]
    if (arg) {
      const value = p.value(arg, type)
      isMade &&= made(value)
      if (!same(value.type, type)) {
        // One that loses fields on the way is no longer all that JavaScript has, also for who calls this function.
        isMade = false
        if (holdsRecord(gives) && recordsIn(type).some((one) => !p.around.carried(one))) p.loosens()
      }
      return p.fit(value, type, true)
    }
    return missing(type) ? p.none(type) : p.refuse(DUORYN.mayBeMissing(typeText(type)), at)
  })
  p.here = at
  if (p.tries && p.around.recurses(to)) p.refuse(DUORYN.triedRecursion())
  if (called.halves && (p.done || (called.once && p.around.recurses(to)))) p.around.tooLate()
  p.done ||= called.once === true
  const code = `${name}(${passed(speaks, [...(context ? contextGiven(p) : []), ...given])})`
  const is = { type: gives, made: isMade, own, blank: called.blank }
  if (tells) return { ...told(p, code, throws), ...is }
  return { code: throws ? p.risky(code) : code, ...is }
}
