/**
 * Regular expressions as the ones of the Rust runtime (the crate `regex`), which finds the same in the same order and
 * needs time in proportion to the text, but names other characters by `.`, `\s` or `i`. So every class is written out
 * here, with the characters that JavaScript itself says it has.
 *
 * Without the flag `u` JavaScript sees an emoji as two halves, and a Rust string can't hold half of one. Most
 * expressions can't tell: `[^,]+` takes both. For one that can (`/^.{1,20}$/` counts them), the halves are characters of
 * a private plane here, and the runtime writes a text that way when it has such characters (`fyrqo::js::Pattern`).
 * Where the start or the end of something that is found could be between two halves, the expression is refused.
 */
import type { Refusal } from '../targets/rule.ts'
import { PATTERNS } from './rules/patterns.ts'

/** What a use of the pattern looks at, beside where it was found. */
export interface Looks {
  /** Its groups. */
  readonly groups?: boolean
  /** The text that was found. */
  readonly pieces?: boolean
  /** The text between what was found. */
  readonly between?: boolean
  /** It looks for all that there are. */
  readonly all?: boolean
  /** Where halves of an emoji count, it only gets texts without one. */
  readonly checked?: boolean
}

/** A group. `lacks`: a match can be without it. `empty`: it can have found nothing, which is a text too. */
export interface Part {
  readonly lacks: boolean
  readonly empty: boolean
}

export interface Translated {
  readonly rust: string
  /** The names of its groups by their number, from 1. */
  readonly groups: readonly (string | undefined)[]
  /** What each group can be, from 1. */
  readonly parts: readonly Part[]
  /** Whether it can tell an emoji from its two halves. */
  readonly halves: boolean
  /** Whether it can find nothing at a place, which is a match too. */
  readonly empty: boolean
}

export class Unmatched extends Error {
  readonly why: Refusal
  constructor(why: Refusal) {
    super(why.text)
    this.why = why
  }
}

const refuse = (why: Refusal): never => {
  throw new Unmatched(why)
}

/** Where the Rust runtime puts half a character: `0xD800` is here. */
const HALVES = 0x100000
const FIRST_HALF = 0xd800
const LAST_HALF = 0xdfff
/** The halves that begin an emoji end here, and those that end one go on to `LAST_LOW`. */
const LAST_FIRST = HALVES + 0x3ff
const LAST_LOW = HALVES + LAST_HALF - FIRST_HALF
/** How many parts may be inside of each other: far more than people write, and far fewer than the runtime refuses. */
const DEEPEST = 40
/** How many steps a pattern may have. Each character of a text can take so many of them. */
const LARGEST = 5000

const isHalf = (code: number): boolean => code >= FIRST_HALF && code <= LAST_HALF

/** The halves of emojis at one end of a piece: what it can begin with, or end with. */
interface Edge {
  /** The second half at its start, the first half at its end: the place outside is inside of an emoji. */
  readonly inside: boolean
  /** Nothing makes it take the other half too, as `.+` does, which takes all that there is. */
  readonly loose: boolean
  /** A group begins or ends there. */
  readonly cut: boolean
}

const WHOLE: Edge = { inside: false, loose: false, cut: false }
const eitherEdge = (a: Edge, b: Edge): Edge => ({
  inside: a.inside || b.inside,
  loose: a.loose || b.loose,
  cut: a.cut || b.cut,
})

/** One piece of a pattern, with what decides whether both sides find the same. */
interface Piece {
  readonly rust: string
  /** It can match without taking a character. */
  readonly empty: boolean
  /** The same inside of an emoji. `^`, `$` and `\b` never match there. */
  readonly anywhere: boolean
  /** It has a group that a match may leave out. */
  readonly unsure: boolean
  readonly group: boolean
  readonly start: Edge
  readonly end: Edge
  /** A group begins or ends between the halves of an emoji. */
  readonly torn: boolean
  /** It takes halves. */
  readonly takes: boolean
  /** It finds something else where an emoji is one character. */
  readonly halves: boolean
  /** It takes one character. `all`: any half is one that it takes. */
  readonly one?: { readonly all: boolean }
  /** How many parts are inside of each other. */
  readonly depth: number
  readonly size: number
}

const NOTHING: Piece = {
  rust: '',
  empty: true,
  anywhere: true,
  unsure: false,
  group: false,
  start: WHOLE,
  end: WHOLE,
  torn: false,
  takes: false,
  halves: false,
  depth: 0,
  size: 0,
}

/** What two pieces have, whichever of them matches. */
const joined = (a: Piece, b: Piece): Piece => ({
  rust: `${a.rust}${b.rust}`,
  empty: a.empty || b.empty,
  anywhere: a.anywhere || b.anywhere,
  unsure: a.unsure || b.unsure,
  group: a.group || b.group,
  start: eitherEdge(a.start, b.start),
  end: eitherEdge(a.end, b.end),
  torn: a.torn || b.torn,
  takes: a.takes || b.takes,
  halves: a.halves || b.halves,
  depth: Math.max(a.depth, b.depth),
  size: a.size + b.size,
})

/** What `b` right after `a` does to an emoji that lies on both. */
function between(a: Piece, b: Piece): Pick<Piece, 'torn' | 'halves'> {
  const meet = a.end.inside && b.start.inside
  return {
    torn: a.torn || b.torn || (meet && (a.end.cut || b.start.cut)),
    halves: a.halves || b.halves || meet,
  }
}

const followed = (a: Piece, b: Piece): Piece => ({
  ...joined(a, b),
  ...between(a, b),
  empty: a.empty && b.empty,
  anywhere: a.anywhere && b.anywhere,
  start: a.anywhere ? eitherEdge(a.start, b.start) : a.start,
  end: b.anywhere ? eitherEdge(a.end, b.end) : b.end,
})

type Range = readonly [from: number, to: number]

let units: string | undefined
let points: string | undefined

/** Every character, in their order: units of UTF-16, or whole ones for the flag `u`. */
function everything(whole: boolean): string {
  const all = (to: number, skips: boolean): string => {
    const parts: string[] = []
    for (let code = 0; code <= to; code++)
      if (!(skips && isHalf(code))) parts.push(String.fromCodePoint(code))
    return parts.join('')
  }
  if (whole) {
    points ??= all(0x10ffff, true)
    return points
  }
  units ??= all(0xffff, false)
  return units
}

const classes = new Map<string, readonly Range[]>()

/** The characters that `atom` takes, as JavaScript itself says. */
function rangesOf(atom: string, flags: string): readonly Range[] {
  const key = `${flags}/${atom}`
  const known = classes.get(key)
  if (known) return known
  const whole = flags.includes('u')
  const all = everything(whole)
  const found = [...all.matchAll(new RegExp(`${atom}+`, `g${flags}`))].map((m): Range => {
    const to = m.index + m[0].length
    const last = whole && isHalf(all.charCodeAt(to - 1)) ? to - 2 : to - 1
    return [all.codePointAt(m.index) ?? 0, all.codePointAt(last) ?? 0]
  })
  // Two halves next to each other in the text of all units read as one character.
  const ranges = whole ? found : apart(all, atom, flags)
  classes.set(key, ranges)
  return ranges
}

/** The units that `atom` takes. The halves of an emoji go to their own place. */
function apart(all: string, atom: string, flags: string): Range[] {
  const ranges: Range[] = []
  for (const m of all.matchAll(new RegExp(`${atom}+`, `g${flags}`))) {
    const [from, to] = [m.index, m.index + m[0].length - 1]
    if (from < FIRST_HALF) ranges.push([from, Math.min(to, FIRST_HALF - 1)])
    if (from <= LAST_HALF && to >= FIRST_HALF)
      ranges.push([
        HALVES + Math.max(from, FIRST_HALF) - FIRST_HALF,
        HALVES + Math.min(to, LAST_HALF) - FIRST_HALF,
      ])
    if (to > LAST_HALF) ranges.push([Math.max(from, LAST_HALF + 1), to])
  }
  return ranges.sort((a, b) => a[0] - b[0])
}

const hex = (code: number): string => `\\x{${code.toString(16).toUpperCase()}}`
const isWord = (code: number): boolean => /^[A-Za-z0-9_]$/.test(String.fromCodePoint(code))
const shown = (code: number): string => (isWord(code) ? String.fromCodePoint(code) : hex(code))

function classOf(ranges: readonly Range[]): string {
  const [first] = ranges
  if (!first) return refuse(PATTERNS.syntax('a class without any character'))
  if (ranges.length === 1 && first[0] === first[1]) return shown(first[0])
  return `[${ranges.map(([a, b]) => (a === b ? shown(a) : `${shown(a)}-${shown(b)}`)).join('')}]`
}

/** The ranges for texts whose emojis stay whole. Only what takes all halves or none is written that way. */
const unbroken = (ranges: readonly Range[]): Range[] =>
  ranges.map((range) => (range[0] >= HALVES ? [0x10000, 0x10ffff] : range))

/** Reads a pattern from its start to its end. JavaScript has read it before, so it has no mistakes. */
class Reader {
  private readonly source: string
  private readonly flags: string
  /** The flag `u`: JavaScript sees whole characters too. */
  private readonly whole: boolean
  private readonly groups: boolean
  /** The text it reads has the halves of an emoji as characters. */
  private readonly apart: boolean
  private at = 0
  readonly names: (string | undefined)[] = []
  readonly parts: Part[] = []

  constructor(source: string, flags: string, groups: boolean, apart: boolean) {
    this.source = source
    this.whole = flags.includes('u')
    this.flags = flags
    this.groups = groups
    this.apart = apart
  }

  private eat(text: string): boolean {
    if (!this.source.startsWith(text, this.at)) return false
    this.at += text.length
    return true
  }

  /** What `pattern` finds right here. */
  private next(pattern: RegExp): RegExpExecArray | undefined {
    const found = new RegExp(pattern.source, 'y')
    found.lastIndex = this.at
    const m = found.exec(this.source)
    if (m) this.at += m[0].length
    return m ?? undefined
  }

  all(): Piece {
    const piece = this.choice()
    if (piece.size > LARGEST || piece.depth > DEEPEST) refuse(PATTERNS.large())
    return piece
  }

  /** Notes that a match can be without the groups that were read since there were `from` of them. */
  private lack(from: number): void {
    this.parts.splice(
      from,
      Number.POSITIVE_INFINITY,
      ...this.parts.slice(from).map((part) => ({ ...part, lacks: true })),
    )
  }

  private choice(): Piece {
    const from = this.parts.length
    let all = this.row()
    if (this.source[this.at] === '|') all = { ...all, depth: all.depth + 1, size: all.size + 1 }
    while (this.eat('|')) {
      const way = this.row()
      const sum = joined(all, { ...way, depth: way.depth + 1, size: way.size + 1 })
      all = { ...sum, rust: `${all.rust}|${way.rust}`, unsure: sum.group }
      this.lack(from)
    }
    return all
  }

  private row(): Piece {
    let all = NOTHING
    while (this.at < this.source.length && !/[|)]/.test(this.source[this.at] ?? ''))
      all = followed(all, this.repeated(this.parts.length, this.term()))
    return { ...all, depth: all.depth + 1 }
  }

  /** `piece` and how often it is there. There were `from` groups before it. */
  private repeated(from: number, piece: Piece): Piece {
    const m = this.next(/([*+?]|\{(\d+)(?:(,)(\d*))?\})(\??)/)
    if (!m) return piece
    const [written, sign, low, comma, high, lazy] = m
    const least = low === undefined ? (sign === '+' ? 1 : 0) : Number(low)
    const open = sign === '*' || sign === '+' || (comma !== undefined && !high)
    const most = open ? Number.POSITIVE_INFINITY : sign === '?' ? 1 : high ? Number(high) : least
    // JavaScript gives up a round that took nothing, and forgets the groups of the round before.
    if (piece.empty && !(least === 1 && most === 1))
      refuse(PATTERNS.syntax('a part that repeats and may be empty'))
    if (piece.unsure && most > 1)
      refuse(PATTERNS.syntax('a group that repeats and that not every round has'))
    if (most === 0) refuse(PATTERNS.syntax('a part that is there zero times'))
    if (least === 0) this.lack(from)
    const times = Math.max(least, open ? least + 1 : most)
    /** `.+`: it takes the second half of an emoji as well as the first. */
    const both = open && piece.one?.all === true
    const edges = both
      ? {
          start: { ...piece.start, loose: false },
          end: { ...piece.end, loose: lazy !== '' },
          halves: least > 1,
        }
      : most > 1 && !piece.one
        ? between(piece, piece)
        : {}
    const { one: _, ...rest } = piece
    return {
      ...rest,
      ...edges,
      rust: `${piece.rust}${written}`,
      empty: least === 0 || piece.empty,
      anywhere: least === 0 || piece.anywhere,
      unsure: piece.unsure || (piece.group && least === 0),
      depth: piece.depth + 1,
      size: piece.size * times + 1,
    }
  }

  private term(): Piece {
    const place = this.next(/\^|\$|\\[bB]/)?.[0]
    if (place) {
      if (/[\^$]/.test(place) && this.flags.includes('m')) refuse(PATTERNS.flag('m'))
      // `\w` has two more letters then, and `\b` with it.
      if (place[0] === '\\' && this.whole && this.flags.includes('i'))
        refuse(PATTERNS.syntax(`\`${place}\` with the flags \`iu\``))
      // Of ASCII letters, as JavaScript's.
      const rust = place[0] === '\\' ? `(?-u:${place})` : place
      if (place !== '\\B' || this.whole) return { ...NOTHING, rust, anywhere: false, size: 1 }
      // It is the only one of them that matches inside of an emoji.
      const edge = { inside: true, loose: true, cut: false }
      return { ...NOTHING, rust, start: edge, end: edge, takes: true, halves: true, size: 1 }
    }
    return this.eat('(') ? this.inside() : this.character()
  }

  private inside(): Piece {
    if (this.next(/\?<?[=!]/))
      return refuse(
        PATTERNS.syntax('a look ahead or behind (`(?=…)`, `(?!…)`, `(?<=…)`, `(?<!…)`)'),
      )
    if (this.next(/\?[ims-]+:/)) return refuse(PATTERNS.syntax('flags for a part of it'))
    const own = !this.eat('?:')
    const number = this.parts.length
    if (own) {
      this.names.push(this.next(/\?<([^>]+)>/)?.[1])
      this.parts.push({ lacks: false, empty: true })
    }
    const group = own && this.groups
    const { one: _, ...piece } = this.choice()
    this.eat(')')
    if (own) this.parts[number] = { lacks: false, empty: piece.empty }
    const inner = { ...piece, depth: piece.depth + 1, size: piece.size + (group ? 2 : 0) }
    if (!group) return { ...inner, rust: `(?:${piece.rust})` }
    const cut = (edge: Edge): Edge => ({ ...edge, cut: edge.inside })
    const [start, end] = [cut(piece.start), cut(piece.end)]
    return { ...inner, rust: `(${piece.rust})`, group: true, start, end }
  }

  private character(): Piece {
    const atom = this.atom()
    const code = atom.codePointAt(0) ?? 0
    const plain = atom.length === 1 && atom !== '.' && !isHalf(code) && !this.flags.includes('i')
    const ranges: readonly Range[] = plain
      ? [[code, code]]
      : rangesOf(atom, this.flags.replace(/[^isu]/g, ''))
    const size = 1 + Math.ceil(ranges.length / 16)
    const halves = this.whole ? [] : ranges.filter(([from]) => from >= HALVES)
    const [from = 0, to = 0] = [halves[0]?.[0], halves.at(-1)?.[1]]
    if (halves.length === 0)
      return { ...NOTHING, rust: classOf(ranges), empty: false, anywhere: false, size }
    return {
      ...NOTHING,
      rust: classOf(this.apart ? ranges : unbroken(ranges)),
      empty: false,
      anywhere: false,
      start: { inside: to > LAST_FIRST, loose: to > LAST_FIRST, cut: false },
      end: { inside: from <= LAST_FIRST, loose: from <= LAST_FIRST, cut: false },
      takes: true,
      halves: true,
      one: { all: halves.length === 1 && from === HALVES && to === LAST_LOW },
      size,
    }
  }

  /** The source of the next part that takes one character. */
  private atom(): string {
    const { source, whole } = this
    if (this.eat('\\')) {
      if (this.next(/[1-9]/) || (this.next(/k(?=<)/) && (whole || source.includes('(?<'))))
        return refuse(PATTERNS.syntax('a reference to one of its groups (`\\1`)'))
      const known = this.next(
        whole
          ? /[pP]\{[^}]*\}|u\{[^}]*\}|u[dD][89abAB][\dA-Fa-f]{2}\\u[dD][c-fC-F][\dA-Fa-f]{2}|u[\dA-Fa-f]{4}|x[\dA-Fa-f]{2}|c[A-Za-z]|[\s\S]/
          : /u[\dA-Fa-f]{4}|x[\dA-Fa-f]{2}|c[A-Za-z]|0[0-7]*|[\s\S]/,
      )
      const name = known?.[0] ?? ''
      if (name === 'c' || /^0./.test(name)) refuse(PATTERNS.syntax(`\`\\${name}\``))
      return `\\${name}`
    }
    if (source[this.at] === '[')
      return this.next(/\[(?:\\[\s\S]|[^\]\\])*\]/)?.[0] ?? refuse(PATTERNS.syntax('an open class'))
    const point = String.fromCodePoint(source.codePointAt(this.at) ?? 0)
    const one = whole ? point : (source[this.at] ?? '')
    this.at += one.length
    return /^[\]{}/]$/.test(one) ? `\\${one}` : one
  }
}

/** Whether JavaScript itself can read it. */
function isValid(source: string, flags: string): boolean {
  try {
    return new RegExp(source, flags).source !== ''
  } catch {
    return false
  }
}

/** The pattern `source` with `flags` in the syntax of the Rust runtime. Throws an `Unmatched` for one that has none. */
export function translate(source: string, flags: string, looks: Looks): Translated {
  const flag = /[vyd]/.exec(flags)?.[0]
  if (flag) refuse(PATTERNS.flag(flag))
  if (!isValid(source, flags)) refuse(PATTERNS.syntax('a mistake'))
  const read = (apart: boolean) => {
    const reader = new Reader(source, flags, looks.groups === true, apart)
    return { ...reader.all(), names: reader.names, parts: reader.parts }
  }
  const piece = read(true)
  const { names, parts } = piece
  const named = names.filter((name) => name !== undefined)
  if (new Set(named).size < named.length || named.some((name) => name.includes('\\')))
    refuse(PATTERNS.syntax('a name that two groups have, or one with a `\\`'))
  if (flags.includes('u'))
    return { rust: piece.rust, groups: names, parts, halves: false, empty: piece.empty }
  /** After it has found nothing at a place, the search goes on inside of an emoji. */
  const enters = looks.all === true && piece.empty && (piece.anywhere || piece.takes)
  const loose = piece.torn || piece.start.loose || piece.end.loose || (enters && piece.takes)
  const cuts = (looks.pieces === true && loose) || (looks.between === true && enters)
  if (cuts && !looks.checked) refuse(PATTERNS.half())
  const halves = piece.halves || enters || cuts
  const rust = halves ? piece.rust : read(false).rust
  return { rust, groups: names, parts, halves, empty: piece.empty }
}
