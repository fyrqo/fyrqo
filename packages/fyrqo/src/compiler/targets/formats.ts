/**
 * How `Intl` writes numbers, dates and names, read from the JavaScript engine of the build: a program in another language
 * has no `Intl`. What is read is a plain pattern. It counts only when it writes what `Intl` writes for many samples.
 */
import type { Value } from './form.ts'

/** What stands around the digits. In a short number, `drop` digits are left out for it: 3 of `12.000` in `12K`. */
export interface NumberStep {
  readonly drop: number
  readonly before: string
  readonly after: string
  /** The same for one below zero. */
  readonly below: string
  readonly behind: string
}

export interface NumberShape {
  readonly point: string
  readonly comma: string
  /** How many digits are between two commas, and behind the last one. */
  readonly group: number
  readonly last: number
  /** With how many digits commas begin. 0: never. */
  readonly from: number
  /** The digits from 0 to 9, when they are others. */
  readonly digits: readonly string[]
  /** As many digits move over the point: 2 for `%`. */
  readonly shift: number
  /** The least digits before the point. */
  readonly whole: number
  /** Two digits are enough for a short number, unless it has more before the point. */
  readonly free: boolean
  readonly none: string
  readonly endless: string
  readonly under: string
  /** By how many digits the number has. A larger one has the last. */
  readonly steps: readonly NumberStep[]
}

/** A number of digits behind the point: what the app works out, or what `Intl` has. */
export interface Places {
  readonly value?: Value
  readonly usual: number
  /** The app says it, so that the other one has to go with it. */
  readonly written: boolean
}

export interface NumberStyle {
  readonly shape: NumberShape
  readonly least: Places
  readonly most: Places
}

/** The part of a date: its place in the calendar of the program. `names`: its text by its number. */
export interface DatePiece {
  readonly before: string
  readonly part: number
  readonly names: readonly string[]
}

export interface DateShape {
  readonly pieces: readonly DatePiece[]
  readonly tail: string
  /** The digits of the year, when they are others. */
  readonly digits: readonly string[]
  /** What the calendar adds to the year. */
  readonly shift: number
  /** The first year whose dates it writes. */
  readonly since: number
}

/** The names of all codes with `letters` letters. One without a name stands for itself. */
export interface NamesShape {
  readonly letters: number
  readonly names: ReadonlyMap<string, string>
}

/** What a written `Intl` format is. */
export type Format =
  | { readonly is: 'number'; readonly style: NumberStyle }
  | { readonly is: 'date'; readonly shape: DateShape }
  | { readonly is: 'names'; readonly shape: NamesShape }

export type Options = Readonly<Record<string, string | number | boolean>>
export type Language = string | readonly string[]

/** `make()`, or nothing for options that JavaScript refuses. */
function made<T>(make: () => T): T | undefined {
  try {
    return make()
  } catch (error) {
    if (error instanceof RangeError || error instanceof TypeError) return undefined
    throw error
  }
}

const DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]

/** The digits from 0 to 9 of a system, when they are others than these. */
function digitsOf(numberingSystem: string): readonly string[] {
  const format = new Intl.NumberFormat('en', { numberingSystem })
  const digits = DIGITS.map((n) => format.format(n))
  return digits.join('') === DIGITS.join('') ? [] : digits
}

/* ---------------------------------------------------------- numbers */

/** The powers of ten that get a step of their own: past them a short number has all of its digits. */
const POWERS = 22
const IN_NUMBER = /^(integer|group|decimal|fraction)$/

const numberFormat = (language: Language, options: Options): Intl.NumberFormat =>
  Reflect.construct(Intl.NumberFormat, [language, options])

/** What stands before and behind the digits of `n`, and how many digits it has before the point. */
function around(format: Intl.NumberFormat, n: number): [string, string, number] {
  const parts = format.formatToParts(n)
  const first = parts.findIndex(({ type }) => IN_NUMBER.test(type))
  const after = parts.slice(first).findIndex(({ type }) => !IN_NUMBER.test(type))
  const last = after < 0 ? parts.length : first + after
  const textOf = (some: typeof parts): string => some.map(({ value }) => value).join('')
  const whole = parts.filter(({ type }) => type === 'integer')
  return [textOf(parts.slice(0, first)), textOf(parts.slice(last)), [...textOf(whole)].length]
}

function readNumber(language: Language, options: Options): NumberShape | undefined {
  const format = numberFormat(language, options)
  const is = format.resolvedOptions()
  const all = new Map<string, unknown>(Object.entries(is))
  const isShort = all.get('notation') === 'compact'
  const free = isShort && all.get('maximumSignificantDigits') === 2
  const isPlain =
    (isShort || all.get('notation') === 'standard') &&
    (free ? all.get('minimumSignificantDigits') === 1 : !all.has('maximumSignificantDigits')) &&
    all.get('roundingIncrement') === 1 &&
    all.get('roundingMode') === 'halfExpand' &&
    all.get('trailingZeroDisplay') === 'auto'
  if (!isPlain) return undefined
  const { maximumFractionDigits: _, ...others } = options
  const rest: Options = { ...others, notation: 'standard', minimumFractionDigits: 1 }
  const parts = numberFormat(language, { ...rest, useGrouping: 'always' }).formatToParts(
    1234567890.5,
  )
  const part = (type: string): string => parts.find((p) => p.type === type)?.value ?? ''
  const groups = parts.filter((p) => p.type === 'integer').map((p) => [...p.value].length)
  const shift = is.style === 'percent' ? 2 : 0
  const last = groups.at(-1) ?? 3
  const grouping = all.get('useGrouping')
  const early = numberFormat(language, rest).formatToParts(10 ** (last - shift))
  const isEarly =
    grouping === 'always' || (grouping === 'auto' && early.some((p) => p.type === 'group'))
  const digits = digitsOf(is.numberingSystem)
  const step = (power: number): NumberStep => {
    const [before, after, whole] = around(format, 2 * 10 ** power)
    const [below, behind] = around(format, -2 * 10 ** power)
    return { drop: isShort ? Math.max(0, power + 1 - whole) : 0, before, after, below, behind }
  }
  return {
    point: part('decimal'),
    comma: part('group'),
    group: groups.at(-2) ?? last,
    last,
    from: grouping === false ? 0 : last + (isEarly ? 1 : 2),
    digits,
    shift,
    whole: is.minimumIntegerDigits,
    free,
    none: format.format(Number.NaN),
    endless: format.format(Number.POSITIVE_INFINITY),
    under: format.format(Number.NEGATIVE_INFINITY),
    steps: Array.from({ length: isShort ? POWERS : 1 }, (_, power) => step(power)),
  }
}

/** 0.`digits` times ten to the power `point` with `places` digits behind the point, all of them in one text. */
function rounded(digits: string, point: number, places: number): string {
  const keep = point + places
  if (keep < 0) return '0'.repeat(places + 1)
  const head = digits.slice(0, keep).padEnd(keep, '0') || '0'
  const isUp = keep < digits.length && digits.charAt(keep) >= '5'
  return (isUp ? String(BigInt(head) + 1n) : head).padStart(places + 1, '0')
}

/** `n` as the program writes it (`js_format_number` in `duoryn/format-helpers.ts`). */
function numberText(shape: NumberShape, n: number, least: number, most: number): string {
  if (Number.isNaN(n)) return shape.none
  const isBelow = n < 0 || Object.is(n, -0)
  if (!Number.isFinite(n)) return isBelow ? shape.under : shape.endless
  const [plain = '', power = '0'] = String(Math.abs(n)).split('e')
  const [front = '', behind = ''] = plain.split('.')
  const all = front + behind
  const digits = all.replace(/^0+/, '')
  const zeros = all.length - digits.length
  const point = digits ? front.length - zeros + Number(power) + shape.shift : 1
  const at = (size: number): NumberStep => {
    const step = shape.steps[Math.min(Math.max(size, 1), shape.steps.length) - 1]
    if (!step) throw new Error('a format without steps')
    return step
  }
  const written = (size: number): [NumberStep, number, string] => {
    const step = at(size)
    const places = shape.free ? Math.max(0, 2 - (size - step.drop)) : most
    return [step, places, rounded(digits, point - step.drop, places)]
  }
  let [step, places, text] = written(point)
  if (text.length - places > Math.max(1, point - step.drop))
    [step, places, text] = written(point + 1)
  const whole = text.slice(0, text.length - places).padStart(shape.whole, '0')
  let rest = text.slice(text.length - places)
  while (rest.length > least && rest.endsWith('0')) rest = rest.slice(0, -1)
  let shown = whole
  if (shape.from > 0 && whole.length >= shape.from) {
    let end = whole.length - shape.last
    shown = whole.slice(end)
    for (; end > 0; end -= shape.group)
      shown = whole.slice(Math.max(0, end - shape.group), end) + shape.comma + shown
  }
  const own = shape.digits
  const other = (t: string): string =>
    own.length ? t.replace(/\d/g, (digit) => own[Number(digit)] ?? digit) : t
  const inside = other(whole === shown ? whole : '') || other(shown)
  const number = inside + (rest ? shape.point + other(rest) : '')
  return isBelow ? step.below + number + step.behind : step.before + number + step.after
}

/** Numbers of every size, those that are rounded to one more digit, and small ones for the forms of a plural. */
const NUMBERS = [
  0,
  -0,
  ...Array.from({ length: 32 }, (_, n) => n + 1),
  ...Array.from({ length: 26 }, (_, i) => i - 5).flatMap((power) =>
    [1, 1.2345, 2, 3.05, 5, 7.25, 9.4999, 9.95, 9.99999].flatMap((n) => {
      const all = Number(`${n}e${power}`)
      return [all, -all]
    }),
  ),
]

const PLACES = ['minimumFractionDigits', 'maximumFractionDigits'] as const

/** `make`, which works each answer out once for the same arguments. They are plain data. */
function once<A extends readonly unknown[], T>(make: (...args: A) => T): (...args: A) => T {
  const known = new Map<string, { readonly is: T }>()
  return (...args) => {
    const key = JSON.stringify(args)
    const found = known.get(key) ?? { is: make(...args) }
    known.set(key, found)
    return found.is
  }
}

const numberShape = once((language: Language, options: Options) =>
  made(() => {
    const format = numberFormat(language, options)
    const is = format.resolvedOptions()
    const shape = readNumber(language, options)
    const [least, most] = [is.minimumFractionDigits ?? 0, is.maximumFractionDigits ?? 0]
    const isRight =
      shape && NUMBERS.every((n) => numberText(shape, n, least, most) === format.format(n))
    return isRight ? { shape, least, most } : undefined
  }),
)

/** How `new Intl.NumberFormat(language, options)` writes. `values`: the options that the app works out. */
export const numberStyle = (
  language: Language,
  options: Options,
  values: { readonly least?: Value; readonly most?: Value } = {},
): NumberStyle | undefined => {
  const found = numberShape(language, options)
  if (!found) return undefined
  const isOpen = values.least !== undefined || values.most !== undefined
  const places = (value: Value | undefined, usual: number, name: string): Places => ({
    ...(value ? { value } : {}),
    usual,
    written: name in options,
  })
  return {
    shape: isOpen ? { ...found.shape, free: false } : found.shape,
    least: places(values.least, found.least, PLACES[0]),
    most: places(values.most, found.most, PLACES[1]),
  }
}

/* ------------------------------------------------------------ dates */

/** The places in the calendar of the program (`js_calendar`). */
const PART: Readonly<Record<string, number>> = {
  year: 0,
  month: 1,
  day: 2,
  hour: 3,
  dayPeriod: 3,
  minute: 4,
  second: 5,
  weekday: 7,
}
/** How many numbers each place has, and the one that it begins with. */
const SIZE = [100, 12, 31, 24, 60, 60, 1000, 7]
const FIRST = [0, 1, 1, 0, 0, 0, 0, 0]
/** What is the same in all of these years. */
const FIXED = /^(literal|timeZoneName|era)$/
const YEARS = [1, 9, 85, 999, 1582, 1969, 2000, 2026, 9999]
const DATES = YEARS.flatMap((year, y) =>
  Array.from({ length: 48 }, (_, i) =>
    timeOf([year, (i % 12) + 1, ((i * 7 + y) % 28) + 1, i % 24, (i * 13) % 60, (i * 29) % 60]),
  ),
)
const UNIVERSAL = /^(UTC|GMT|Etc\/UTC|Etc\/GMT)$/i

function timeOf([year = 1970, month = 1, day = 1, ...time]: readonly number[]): Date {
  const date = new Date(0)
  date.setUTCFullYear(year, month - 1, day)
  const [hour = 0, minute = 0, second = 0] = time
  date.setUTCHours(hour, minute, second)
  return date
}

const dateFormat = (language: Language, options: Options): Intl.DateTimeFormat =>
  Reflect.construct(Intl.DateTimeFormat, [language, options])

/** A date whose `part` is `n`. The days of the week are those of a week that begins on a Sunday. */
const having = (part: number, n: number): Date =>
  part === 7
    ? timeOf([2026, 2, n + 1, 0, 0, 0])
    : timeOf([2001, 1, 1, 0, 0, 0].map((usual, at) => (at !== part ? usual : at ? n : 2000 + n)))

function readDate(format: Intl.DateTimeFormat): DateShape | undefined {
  const pieces: DatePiece[] = []
  const { calendar, numberingSystem } = format.resolvedOptions()
  const digits = digitsOf(numberingSystem)
  const usual = (text: string): number =>
    Number([...text].map((c) => (digits.includes(c) ? digits.indexOf(c) : c)).join(''))
  let [before, shift] = ['', 0]
  const parts = format.formatToParts(having(0, 26))
  for (const [i, { type, value }] of parts.entries()) {
    const part = PART[type]
    if (FIXED.test(type)) {
      before += value
      continue
    }
    if (part === undefined) return undefined
    const at = (n: number): string => format.formatToParts(having(part, n))[i]?.value ?? ''
    const isLong = part === 0 && [...value].length > 2
    if (isLong) shift = usual(at(0)) - 2000
    const first = FIRST[part] ?? 0
    const all = Array.from({ length: SIZE[part] ?? 0 }, (_, n) => at(n + first))
    const names = isLong ? [] : [...Array.from({ length: first }, () => ''), ...all]
    pieces.push({ before, part, names })
    before = ''
  }
  // Another calendar has the days of the Julian one before it ended.
  return { pieces, tail: before, digits, shift, since: calendar === 'gregory' ? 1 : 1583 }
}

/** `date` as the program writes it (`js_format_date`). */
function dateText({ pieces, tail, digits, shift }: DateShape, date: Date): string {
  const calendar = [
    date.getUTCFullYear(),
    date.getUTCMonth() + 1,
    date.getUTCDate(),
    date.getUTCHours(),
    date.getUTCMinutes(),
    date.getUTCSeconds(),
    0,
    date.getUTCDay(),
  ]
  const shown = pieces.map(({ before, part, names }) => {
    const n = calendar[part] ?? 0
    if (names.length) return before + (names[part ? n : n % 100] ?? '')
    const year = String(n + shift)
    return before + (digits.length ? year.replace(/\d/g, (d) => digits[Number(d)] ?? d) : year)
  })
  return shown.join('') + tail
}

/** Whether the options name the zone that all servers have. */
export const isUniversal = (options: Options): boolean => UNIVERSAL.test(String(options.timeZone))

const universalShape = once((language: Language, options: Options) =>
  made(() => {
    const format = dateFormat(language, options)
    const shape = readDate(format)
    const isRight = (date: Date): boolean =>
      shape !== undefined &&
      (date.getUTCFullYear() < shape.since || dateText(shape, date) === format.format(date))
    return DATES.every(isRight) ? shape : undefined
  }),
)

/** How `new Intl.DateTimeFormat(language, options)` writes. */
export const dateShape = (language: Language, options: Options): DateShape | undefined =>
  isUniversal(options) ? universalShape(language, options) : undefined

const DAY = ['weekday', 'year', 'month', 'day']
const TIME = ['dayPeriod', 'hour', 'minute', 'second', 'fractionalSecondDigits']

const SHOWN = ['year', 'month', 'day', 'hour', 'minute', 'second']

/** The options of `new Intl.DateTimeFormat()` for `date.toLocaleDateString(…)` and its like (ECMA-402). */
export function dateOptions(method: string, options: Options): Options {
  const asked = [
    ...(method === 'toLocaleTimeString' ? [] : DAY),
    ...(method === 'toLocaleDateString' ? [] : TIME),
  ]
  // Options that name none of the parts that the method is about get the usual ones.
  if ([...asked, 'dateStyle', 'timeStyle'].some((name) => name in options)) return options
  const shown = SHOWN.filter((name) => asked.includes(name))
  return { ...options, ...Object.fromEntries(shown.map((name) => [name, 'numeric'])) }
}

/* ------------------------------------------------------------ names */

const LETTERS = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ']
const codes = (letters: number): string[] =>
  letters === 0 ? [''] : codes(letters - 1).flatMap((code) => LETTERS.map((next) => code + next))
const NAMED: Readonly<Record<string, number>> = { region: 2, currency: 3 }

const allNames = once((language: Language, options: Options, letters: number) =>
  made((): NamesShape => {
    const names: Intl.DisplayNames = Reflect.construct(Intl.DisplayNames, [language, options])
    const all = codes(letters).map((code) => [code, names.of(code) ?? code] as const)
    return { letters, names: new Map(all.filter(([code, name]) => code !== name)) }
  }),
)

/** The names that `new Intl.DisplayNames(language, options)` knows. */
export const namesShape = (language: Language, options: Options): NamesShape | undefined => {
  const letters = NAMED[String(options.type)]
  return letters && options.fallback !== 'none' ? allNames(language, options, letters) : undefined
}
