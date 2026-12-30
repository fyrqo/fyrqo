/**
 * The fast way to the body of an endpoint in Duoryn: `fromJson` reads it into the record that the endpoint takes, in one
 * go, and the limits of the schema are looked at there. It only says yes. What it does not take, for whatever reason,
 * goes the long way (`validator-duoryn.ts`), which knows JavaScript's rules and what to say of each fault.
 *
 * `fromJson` refuses more than `JSON.parse`, such as a name that is there twice. It is more lenient in two places: it
 * leaves out names that the record does not have, and to it a `null` is a missing value.
 */
import { type EndpointInput, fieldName, type Type, text } from '#compiler/duoryn'
import { fits, patternsOf } from './validator-duoryn.ts'
import type { CheckNode, Limit } from './validator-nodes.ts'

/** What a value has to be, `undefined` where only the long way can tell. An empty list: its type says it all. */
type Tests = string[] | undefined

/** The largest whole number that JavaScript is sure of. */
const WHOLE_LARGEST = '9007199254740991.0'

const opposite: Record<string, string> = { '<': '>=', '>': '<=', '<=': '>', '>=': '<' }

/** That `value`, a Float or an Int, keeps to `limits`. */
const within = (limits: readonly Limit[], value: string, whole = false): Tests => {
  const all = limits.map(({ op, value: limit }) => {
    const against = opposite[op]
    if (!against || !Number.isFinite(limit) || (whole && !Number.isSafeInteger(limit)))
      return undefined
    const shown = String(limit).replace('e+', 'e')
    return `${value} ${against} ${whole || /[.e]/.test(shown) ? shown : `${shown}.0`}`
  })
  return every(all.map((test) => (test ? [test] : undefined)))
}

/** All of them, or `undefined` when one is not known. */
function every(all: readonly Tests[]): Tests {
  const out: string[] = []
  for (const tests of all) {
    if (!tests) return undefined
    out.push(...tests)
  }
  return out
}

/** How long a text is. JavaScript's schemas count characters, of which each has at least one byte. */
function lengths(limits: readonly Limit[], value: string): Tests {
  if (limits.every(({ op, value: limit }) => op === '<' && limit <= 1))
    return limits.some(({ value: limit }) => limit === 1) ? [`${value}.len > 0`] : []
  return within(limits, `${value}.chars().len`, true)
}

/** The checks of one server, a function for each type with its schema. */
export class SureChecks {
  private readonly names = new Map<string, string>()
  private depth = 0
  readonly code: string[] = []

  /** `nodes`: the schemas, by the name of their check. */
  constructor(private readonly nodes: ReadonlyMap<string, CheckNode>) {}

  /** The function that reads a body as `input` takes it when `check` surely lets it through, or `undefined`. */
  reader(check: string, input: EndpointInput): string | undefined {
    const fits = this.tests(check, input.type, input.named, '_v')
    if (!fits) return undefined
    const name = `sure_${this.code.length}`
    const all = fits.length ? `if ${fits.join(' && ')} { Some(_v) } else { None }` : 'Some(_v)'
    // Whether each missing value is one that is not there.
    const none = all.includes('_none') ? `let _none = _b.indexOf("null", 0) == _b.len ` : ''
    this.code.push(
      `private fn ${name}(_b: Bytes) -> Option<${input.named(input.type)}> {
    let _text = tryText(_b).getOr("")
    match fromJson<${input.named(input.type)}>(_text) { Ok(_v) { ${none}return ${all} } Err(_why) { return None } }
}`,
    )
    return name
  }

  private tests(check: string, type: Type, named: (type: Type) => string, value: string): Tests {
    const n = this.nodes.get(check)
    // Schemas in others, and those that a `fromJson` of this type does not stand for.
    if (!n || n.file || n.nothing || n.all.length || n.any || n.one || n.not) return undefined
    const [is = '', ...more] = n.types.filter((t) => t !== 'null')
    if (more.length || n.types.length > 1) return undefined
    const chosen = this.chosen(n, type, value)
    if (!chosen) return undefined
    const own = (): Tests => {
      if (type.is === 'text' && is === 'string')
        return every([
          lengths(n.lengths, value),
          patternsOf(n).map(({ source }) => fits(source, value)),
        ])
      if (type.is === 'number' && is === 'number') return within(n.numbers, value)
      if (type.is === 'number' && is === 'integer')
        return every([
          [`floor(${value}) == ${value}`, `abs(${value}) <= ${WHOLE_LARGEST}`],
          within(n.numbers, value),
        ])
      if (type.is === 'flag' && is === 'boolean') return []
      if (type.is === 'list' && is === 'array') return this.list(n, type.of, named, value)
      if (type.is === 'record' && is === 'object') return this.record(n, type.fields, named, value)
      return undefined
    }
    return every([own(), chosen])
  }

  /** That a text is one of those that `enum` and `const` have. */
  private chosen({ choices }: CheckNode, type: Type, value: string): Tests {
    return every(
      choices.map(({ values }) => {
        const all = values.map((json): unknown => JSON.parse(json))
        const texts = all.filter(
          (v): v is string => typeof v === 'string' && !/\p{Surrogate}/u.test(v),
        )
        if (type.is !== 'text' || texts.length < all.length || !texts.length) return undefined
        return [`(${texts.map((t) => `${value} == ${text(t)}`).join(' || ')})`]
      }),
    )
  }

  private list(n: CheckNode, of: Type, named: (type: Type) => string, value: string): Tests {
    const item = n.item && this.tests(n.item, of, named, '_i')
    if (!item) return undefined
    return every([
      within(n.sizes, `${value}.len`, true),
      item.length
        ? [this.call(item, of, named, (name, none) => `${value}.all(_i => ${name}(_i${none}))`)]
        : [],
    ])
  }

  private record(
    n: CheckNode,
    fields: ReadonlyMap<string, Type>,
    named: (type: Type) => string,
    value: string,
  ): Tests {
    // What it says of other names, nobody looks at here.
    if (n.extra !== undefined || n.needs.length || n.fields.length !== fields.size) return undefined
    return every(
      n.fields.map(({ name, check, required, fallback }) => {
        const type = fields.get(name)
        const at = `${value}.${fieldName(name)}`
        if (type?.is !== 'maybe') return type && this.tests(check, type, named, at)
        // A `null` is one of the values, or there is one for a missing field: the long way tells them apart.
        if (type.empty !== 'undefined' || required || fallback !== undefined) return undefined
        const some = `_s${this.depth++}`
        const inner = this.tests(check, type.of, named, some)
        if (!inner) return undefined
        const fits = inner.length ? inner.join(' && ') : 'true'
        return [`(match ${at} { Some(${some}) { ${fits} } None { _none } })`]
      }),
    )
  }

  /** `tests` of the parameter `_i` as a function of its own, called as `write` says. */
  private call(
    tests: readonly string[],
    of: Type,
    named: (type: Type) => string,
    write: (name: string, none: string) => string,
  ): string {
    const all = tests.join(' && ')
    const none = all.includes('_none')
    const known = this.names.get(`${named(of)} ${all}`)
    const name = known ?? `fits_${this.names.size}`
    if (!known) {
      this.names.set(`${named(of)} ${all}`, name)
      this.code.push(
        `private fn ${name}(_i: ${named(of)}${none ? ', _none: Bool' : ''}) -> Bool { return ${all} }`,
      )
    }
    return write(name, none ? ', _none' : '')
  }
}
