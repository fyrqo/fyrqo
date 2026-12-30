/** A function of the form as one in Duoryn. */

import type { PortableError } from '../targets/errors.ts'
import type { Fn, Step, Value } from '../targets/form.ts'
import { type FunctionType, maybe, missing, NEVER, type Type } from '../targets/types.ts'
import { Blanks, hasBlanks } from './blank.ts'
import type { Around, Called } from './code.ts'
import { saidByCalls } from './contexts.ts'
import { ENDPOINT_NEEDS, nameIn } from './names.ts'
import { Printer } from './print.ts'
import { changesAnswers } from './request.ts'
import { DUORYN } from './rules.ts'
import { isMany, LANGUAGE } from './speech.ts'
import { ends, indent, statements } from './steps.ts'

/** Variables that hold something that was not `made` here, or that is not `own`. */
export interface Mixed {
  readonly made: Set<string>
  readonly own: Set<string>
  /** What the elements say that are in them. */
  readonly blanks: Blanks
}

export const nothingMixed = (): Mixed => ({
  made: new Set(),
  own: new Set(),
  blanks: new Blanks(),
})

const learned = ({ made, own, blanks }: Mixed): number => made.size + own.size + blanks.learned

/** The parameter `name` of the form when `takes` gives it a default. */
const hasDefault = (takes: readonly Step[], name: string): boolean =>
  takes.some(
    (s) =>
      s.op === 'keep' &&
      s.value.op === 'default' &&
      s.value.value.op === 'helper' &&
      s.value.value.name === name,
  )

/** What a function takes when TypeScript says `params`: one with a default may be left out. */
export const paramTypes = (fn: Fn, params: readonly Type[]): Type[] =>
  fn.params.map((name, i) => {
    const type = params[i] ?? NEVER
    return hasDefault(fn.body.takes, name) ? maybe(type, 'undefined') : type
  })

/** A function of the app. */
export function functionCode(around: Around, fn: Fn, called: Called, isPrivate: boolean): string {
  const mixed = nothingMixed()
  for (;;) {
    const before = learned(mixed)
    const { code, lifted } = functionOnce(around, fn, called, isPrivate, mixed)
    // A loop may read a variable before the place that sets it, so what was learned there counts from the start.
    if (learned(mixed) === before) return [code, ...lifted].join('\n\n')
  }
}

/** Whether `form` has a step or an operation of this kind in it. */
export const has = (form: unknown, op: Step['op']): boolean =>
  typeof form === 'object' &&
  form !== null &&
  (Reflect.get(form, 'op') === op || Object.values(form).some((part) => has(part, op)))

/** Whether it is a function without a result, such as a handler. */
export const givesNothing = (type: Type): boolean =>
  type.is === 'function' && type.gives.is === 'nothing'

const READS_LANGUAGE = new RegExp(`\\b${LANGUAGE}\\b`)

/** Stands for what a function in another one reads of it, until all of that is known. */
export const OWN_TAKES = '@takes@'

export function functionOnce(
  around: Around,
  fn: Fn,
  called: Called,
  isPrivate: boolean,
  mixed: Mixed,
  outer?: Printer,
  self?: { readonly name: string; readonly type: FunctionType },
): {
  code: string
  takes: readonly string[]
  lifted: readonly string[]
  aside: PortableError | undefined
} {
  const { gives, throws } = called
  const p = new Printer(around, gives, throws, fn.at, fn, mixed, outer)
  if (gives.is === 'nothing' && gives.empty === 'either') p.refuse(DUORYN.whichMissing())
  if (self) p.itself(self.name, self.type, called)
  // Before the variables of the code, which may have these names.
  const adds = has(fn.body, 'give')
  const asked = called.endpoint || called.context
  const first = called.speaks ? [`${LANGUAGE}: Int`] : []
  if (asked) first.push(`${p.fresh('ctx')}: Asked`)
  if (asked && around.locals) first.push(`${p.fresh(adds ? 'given' : 'locals')}: Locals`)
  const leaves = gives.is === 'leaving'
  if (leaves) first.push(`${p.fresh('response')}: Answer`)
  const speaks = called.speaks || (called.endpoint && isMany(around.speech))
  p.request =
    outer?.request ??
    (asked
      ? ['_ctx', ...(around.locals ? ['_locals'] : []), ...(leaves ? ['_answer'] : [])]
      : []
    ).concat(speaks ? [LANGUAGE] : [])
  if (isMany(around.speech)) p.fresh('lang')
  const params = fn.params.map((name, i) => {
    const type = called.params[i] ?? NEVER
    const code = p.fresh(nameIn(fn.body.takes, name, name))
    p.hold(name, { code, type, made: called.exact === true })
    return `${code}: ${p.typed(type)}`
  })
  p.tells = called.tells
  const is = called.tells ?? p.typed(gives)
  const result = throws ? `Result<${is}>` : is
  const { takes, does } = fn.body
  // Both are asked, as each refuses what has no form.
  const said = asked ? [changesAnswers(p, fn.body), saidByCalls(p, fn.body)] : []
  if (called.tells || said.includes(true)) p.sent = p.fresh('sent')
  const lines = [
    ...(leaves ? [`var ${p.fresh('answer')} = _response`] : []),
    ...(adds ? [`var ${p.fresh('locals')} = _given`] : []),
    ...(p.sent ? [`var ${p.sent} = nothingGiven()`] : []),
    ...statements(p, takes),
  ]
  if ('gives' in does)
    lines.push(...statements(p, [{ op: 'return', value: does.gives, ending: does.ending }]))
  else {
    lines.push(...statements(p, does.steps))
    // The type of what a component shows does not tell that it may be nothing.
    const mayEnd =
      missing(gives) === 'undefined' || /^(never|acted|passed|leaving|markup)$/.test(gives.is)
    if (!ends(does.steps, p.over))
      lines.push(
        mayEnd
          ? p.returned(undefined)
          : `return ${throws ? `Ok(${p.told(p.never(gives))})` : p.told(p.never(gives))}`,
      )
  }
  if (called.endpoint && speaks && lines.some((line) => READS_LANGUAGE.test(line)))
    lines.unshift(`let ${LANGUAGE} = _ctx.lang`)
  const taken = [
    ...[...p.takes.values()].map(({ from, own, type }) => ({ from, own, type: p.typed(type) })),
    ...(outer?.ofRequest(lines.join('\n')) ?? []),
  ]
  params.unshift(...first, ...taken.map(({ own, type }) => `${own}: ${type}`))
  if (params.length > 16) p.refuse(DUORYN.manyParams(), fn.at)
  const uses = called.acts ? ` uses ${ENDPOINT_NEEDS}` : ''
  const head = `${isPrivate ? 'private ' : ''}fn ${called.name}(${params.join(', ')}) -> ${result}${uses}`
  const all = lines.map((line) => `${indent(line)}\n`).join('')
  const passed = taken.map(({ own }) => own).join(', ')
  return {
    code: `${head} {\n${passed ? all.replaceAll(OWN_TAKES, passed) : all.replaceAll(new RegExp(`${OWN_TAKES}(, )?`, 'g'), '')}}`,
    takes: taken.map(({ from }) => from),
    lifted: outer ? [] : p.lifted,
    aside: p.needsAside,
  }
}

/** A constant of a module, whose value nothing can catch an error of. */
export function constantCode(
  around: Around,
  name: string,
  {
    value,
    type,
    at,
    needs,
    speaks,
    path,
  }: { value: Value; type: Type; at: number; needs: boolean; speaks: number; path: string },
): string {
  const p = new Printer(around, undefined, false, at, value)
  const uses = needs ? ` uses ${ENDPOINT_NEEDS}` : ''
  if (speaks) {
    p.fresh('lang')
    p.request = [LANGUAGE]
  }
  const [is, { code: own, blank }] = [p.typed(type), p.fitted(p.value(value, type), type)]
  if (hasBlanks(type)) around.blanks.notes(path, blank)
  // One that says something has a value for each language.
  const places = Array.from({ length: speaks }, (_, i) => i).join(', ')
  const code = speaks
    ? `private const ${name}: List<${is}>${uses} = [${places}].map(${LANGUAGE} => ${own})`
    : `private const ${name}: ${is}${uses} = ${own}`
  return [code, ...p.lifted].join('\n\n')
}
