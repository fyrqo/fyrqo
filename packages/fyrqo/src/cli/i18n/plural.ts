/**
 * Plural forms: a locale's CLDR categories (from `Intl.PluralRules`) and the gettext
 * `Plural-Forms` expression for them, which both runtimes evaluate (Rust has no `Intl`).
 * The expression is derived from `Intl` (see `pluralRule`).
 */
import { pluralCategories } from '#i18n/message'

type Token = string | number

function tokenize(expr: string): Token[] {
  const out: Token[] = []
  const re = /\s*(\d+|n|==|!=|<=|>=|&&|\|\||[()?:<>%!])\s*/y
  for (let at = 0; at < expr.length; at = re.lastIndex) {
    const t = re.exec(expr)?.[1]
    if (t === undefined) throw new SyntaxError(`unexpected "${expr.slice(at)}"`)
    out.push(/^\d+$/.test(t) ? Number(t) : t)
  }
  return out
}

/** Evaluates a gettext plural expression for integer `n` (the same grammar the Rust runtime reads). */
export function evalPlural(expr: string, n: number): number {
  const tokens = tokenize(expr)
  let i = 0
  const peek = (): Token | undefined => tokens[i]
  const next = (): Token | undefined => tokens[i++]
  const expect = (token: Token): void => {
    if (next() !== token) throw new SyntaxError(`"${token}" is missing`)
  }
  const ternary = (): number => {
    const c = or()
    if (peek() !== '?') return c
    next()
    const a = ternary()
    expect(':')
    const b = ternary()
    return c ? a : b
  }
  const or = (): number => {
    let v = and()
    while (peek() === '||') {
      next()
      const r = and()
      v = v || r ? 1 : 0
    }
    return v
  }
  const and = (): number => {
    let v = eq()
    while (peek() === '&&') {
      next()
      const r = eq()
      v = v && r ? 1 : 0
    }
    return v
  }
  const eq = (): number => {
    let v = rel()
    while (peek() === '==' || peek() === '!=') {
      const op = next()
      const r = rel()
      v = (op === '==' ? v === r : v !== r) ? 1 : 0
    }
    return v
  }
  const rel = (): number => {
    let v = mod()
    while (peek() === '<' || peek() === '>' || peek() === '<=' || peek() === '>=') {
      const op = next()
      const r = mod()
      v = (op === '<' ? v < r : op === '>' ? v > r : op === '<=' ? v <= r : v >= r) ? 1 : 0
    }
    return v
  }
  const mod = (): number => {
    let v = unary()
    while (peek() === '%') {
      next()
      const r = unary()
      v = r === 0 ? 0 : v % r
    }
    return v
  }
  const unary = (): number => {
    const t = next()
    if (t === '!') return unary() ? 0 : 1
    if (t === '(') {
      const v = ternary()
      expect(')')
      return v
    }
    if (t === 'n') return n
    if (typeof t === 'number') return t
    throw new SyntaxError('a number is missing')
  }
  const value = ternary()
  if (i < tokens.length) throw new SyntaxError(`unexpected "${tokens.slice(i).join(' ')}"`)
  return value
}

function mostCommon(list: number[]): number {
  const count = new Map<number, number>()
  for (const i of list) count.set(i, (count.get(i) ?? 0) + 1)
  return [...count].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? 0
}

/** Conditions for the values of `list` (indexed by `x`) that aren't `skip`, as ranges by category. */
function ranges(list: number[], x: string, skip: number, parts: [string, number][]): void {
  const byCategory = new Map<number, string[]>()
  for (let r = 0; r < list.length; ) {
    const i = list[r] as number
    let e = r
    while (e + 1 < list.length && list[e + 1] === i) e++
    if (i !== skip) byCategory.set(i, [...(byCategory.get(i) ?? []), span(x, r, e)])
    r = e + 1
  }
  for (const [i, spans] of byCategory)
    parts.push([
      spans.length === 1 ? (spans[0] as string) : spans.map((c) => `(${c})`).join(' || '),
      i,
    ])
}

/** `n` in `a…b`, as a gettext condition on `x` (`n` or `n % 100`). */
const span = (x: string, a: number, b: number): string =>
  a === b ? `${x} == ${a}` : `${x} >= ${a} && ${x} <= ${b}`

/**
 * A locale's plural categories (CLDR order) and the gettext expression giving, for an integer
 * `n`, the index of its category: derived from `Intl.PluralRules`. Integer plural rules depend on
 * a few exact values, on `n % 100` (which covers `n % 10`) and, in some languages, on millions,
 * so the expression is: exact values, then millions, then ranges of `n % 100`.
 */
export function pluralRule(locale: string) {
  const cached = ruleCache.get(locale)
  if (cached) return cached
  const rule = buildRule(locale)
  ruleCache.set(locale, rule)
  return rule
}
const ruleCache = new Map<string, ReturnType<typeof buildRule>>()
function buildRule(locale: string): { categories: string[]; expr: string } {
  const categories = pluralCategories(locale)
  if (categories.length === 1) return { categories, expr: '0' }
  const rules = new Intl.PluralRules(locale)
  const idx = (n: number): number => categories.indexOf(rules.select(n))
  const periodic = Array.from({ length: 100 }, (_, r) => idx(200 + r))
  // (A few rare languages also look at `n % 1000`; for them this is exact below 200.)
  const parts: [string, number][] = []
  for (let n = 0; n < 200; ) {
    const i = idx(n)
    if (i === periodic[n % 100]) {
      n++
      continue
    }
    let m = n
    while (m + 1 < 200 && idx(m + 1) === i && idx(m + 1) !== periodic[(m + 1) % 100]) m++
    parts.push([span('n', n, m), i])
    n = m + 1
  }
  const million = idx(1_000_000)
  if (million !== periodic[0]) parts.push(['n != 0 && n % 1000000 == 0', million])
  // Most languages decide by the last digit, the teens aside (Russian, Polish): `n % 10`.
  const byTen = Array.from({ length: 10 }, (_, r) => periodic[20 + r] as number)
  const tens = periodic.every((i, r) => (r >= 10 && r < 20) || i === byTen[r % 10])
  const fallback = mostCommon(tens ? byTen : periodic)
  if (tens) {
    const teens = periodic.map((i, r) => (r >= 10 && r < 20 && i !== byTen[r % 10] ? i : -1))
    ranges(teens, 'n % 100', -1, parts)
  }
  ranges(tens ? byTen : periodic, tens ? 'n % 10' : 'n % 100', fallback, parts)
  const expr = parts.reduceRight<string>(
    (rest, [cond, i]) => `${cond} ? ${i} : ${rest}`,
    String(fallback),
  )
  return { categories, expr }
}

/** The `Plural-Forms` header value. */
export const pluralFormsHeader = (locale: string): string => {
  const r = pluralRule(locale)
  return `nplurals=${r.categories.length}; plural=${r.expr};`
}

/** Numbers of every category. First those that say a category best: `one` holds 0 in French, `zero` 10 in Latvian. */
const SAMPLES = [1, 2, 0, ...Array.from({ length: 197 }, (_, i) => i + 3), 1_000_000]

/**
 * Which form of a file each of the locale's categories is, when the file has this `Plural-Forms` header. Gettext gives
 * every file its own order and number of forms: Russian has no form of `other` there, which no whole number takes. Such
 * a category gets the last form. A template's header (`plural=EXPRESSION`) says nothing.
 */
export function formOrder(
  header: string,
  locale: string,
): { count: number; order: number[] } | undefined {
  const [, nplurals = '', theirs = ''] =
    /^\s*nplurals\s*=\s*(\w+)\s*;\s*plural\s*=([^;]+);?\s*$/.exec(header) ?? []
  if (nplurals === 'INTEGER') return undefined
  const count = Number(nplurals)
  if (!Number.isSafeInteger(count) || count < 1) throw new SyntaxError('`nplurals` is not a number')
  const { categories, expr } = pluralRule(locale)
  const order: number[] = []
  for (const n of SAMPLES) {
    const form = evalPlural(theirs, n)
    if (form >= count) throw new SyntaxError(`${n} takes form ${form} of ${count}`)
    order[evalPlural(expr, n)] ??= form
  }
  return { count, order: categories.map((_, i) => order[i] ?? count - 1) }
}
