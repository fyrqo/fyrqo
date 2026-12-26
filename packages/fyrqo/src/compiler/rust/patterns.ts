/**
 * Regular expressions as the ones of the Rust runtime (`regex-lite`), which finds the same in the same order and needs
 * time in proportion to the text, but names other characters by `.`, `\s` or `i`. So every class is written out here,
 * with the characters that JavaScript itself says it has. Without the flag `u` JavaScript sees an emoji as two halves:
 * those are characters of a private plane here, and the runtime writes a text that way when it holds one.
 */
import type { Refusal } from '../targets/rule.ts'
import { PATTERNS } from './rules/patterns.ts'

/** What a use of the pattern looks at, beside where it was found. */
export interface Looks {
  /** Its groups. */
  readonly groups: boolean
  /** The text that was found, or what is between. */
  readonly pieces: boolean
}

export interface Translated {
  readonly rust: string
  /** The names of its groups by their number, from 1. */
  readonly groups: readonly (string | undefined)[]
  /** Whether it sees an emoji as two halves. */
  readonly halves: boolean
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
export const HALVES = 0x100000
const FIRST_HALF = 0xd800
const LAST_HALF = 0xdfff
/** The runtime refuses more groups in groups than 50, and a pattern of more than 10 MB. */
const DEEPEST = 40
const LARGEST = 20_000

const isHalf = (code: number): boolean => code >= FIRST_HALF && code <= LAST_HALF

/** One piece of a pattern, with what decides whether both sides agree on what repeats it. */
interface Piece {
  readonly rust: string
  /** It can match without taking a character. */
  readonly empty: boolean
  /** It has a group that a match may leave out. */
  readonly unsure: boolean
  readonly group: boolean
  /** It takes one half of an emoji. */
  readonly half: boolean
  readonly size: number
}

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
  if (whole) return (points ??= all(0x10ffff, true))
  return (units ??= all(0xffff, false))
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

const isHalfRange = ([from, to]: Range): boolean => to >= HALVES && from <= HALVES + 0x7ff

/** Reads a pattern from its start to its end. JavaScript has read it before, so it has no mistakes. */
class Reader {
  private readonly source: string
  private readonly flags: string
  private readonly whole: boolean
  private readonly looks: Looks
  private at = 0
  private depth = 0
  readonly names: (string | undefined)[] = []

  constructor(source: string, flags: string, looks: Looks) {
    this.source = source
    this.whole = flags.includes('u')
    this.flags = flags.replace(/[^isu]/g, '')
    this.looks = looks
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
    if (piece.size > LARGEST) refuse(PATTERNS.large())
    return piece
  }

  private choice(): Piece {
    if (++this.depth > DEEPEST) refuse(PATTERNS.large())
    const ways = [this.row()]
    while (this.eat('|')) ways.push(this.row())
    this.depth--
    const [only] = ways
    if (only && ways.length === 1) return only
    const group = ways.some((w) => w.group)
    return {
      rust: ways.map((w) => w.rust).join('|'),
      empty: ways.some((w) => w.empty),
      unsure: group,
      group,
      half: ways.some((w) => w.half),
      size: ways.reduce((sum, w) => sum + w.size + 1, 0),
    }
  }

  private row(): Piece {
    const parts: Piece[] = []
    while (this.at < this.source.length && !/[|)]/.test(this.source[this.at] ?? ''))
      parts.push(this.repeated(this.term()))
    return {
      rust: parts.map((p) => p.rust).join(''),
      empty: parts.every((p) => p.empty),
      unsure: parts.some((p) => p.unsure),
      group: parts.some((p) => p.group),
      half: parts.some((p) => p.half),
      size: parts.reduce((sum, p) => sum + p.size, 0),
    }
  }

  private repeated(piece: Piece): Piece {
    const m = this.next(/([*+?]|\{(\d+)(?:(,)(\d*))?\})\??/)
    if (!m) return piece
    const [written, sign, low, comma, high] = m
    const least = low === undefined ? (sign === '+' ? 1 : 0) : Number(low)
    const open = sign === '*' || sign === '+' || (comma !== undefined && !high)
    const most = open ? Number.POSITIVE_INFINITY : sign === '?' ? 1 : high ? Number(high) : least
    // JavaScript gives up a round that took nothing, and forgets the groups of the round before.
    if (piece.empty && !(least === 1 && most === 1))
      refuse(PATTERNS.syntax('a part that repeats and may be empty'))
    if (piece.unsure && most > 1)
      refuse(PATTERNS.syntax('a group that repeats and that not every round has'))
    const times = Math.max(least, Number.isFinite(most) ? most : least + 1)
    if (times > LARGEST) refuse(PATTERNS.large())
    return {
      rust: `${piece.rust}${written}`,
      empty: least === 0,
      unsure: piece.unsure || (piece.group && least === 0),
      group: piece.group,
      // As many as there are take both halves.
      half: piece.half && !(open && least < 2),
      size: piece.size * times + 1,
    }
  }

  private readonly place = (rust: string): Piece => ({
    rust,
    empty: true,
    unsure: false,
    group: false,
    half: false,
    size: 1,
  })

  private term(): Piece {
    if (this.eat('^')) return this.place('^')
    if (this.eat('$')) return this.place('$')
    const border = this.next(/\\[bB]/)
    if (border) {
      // `\w` has two more letters then, and `\b` with it.
      if (/iu|ui/.test(this.flags)) refuse(PATTERNS.syntax(`\`${border[0]}\` with the flags \`iu\``))
      return this.place(border[0])
    }
    if (this.eat('(')) return this.inside()
    return this.character()
  }

  private inside(): Piece {
    if (this.next(/\?<?[=!]/))
      return refuse(PATTERNS.syntax('a look ahead or behind (`(?=…)`, `(?!…)`, `(?<=…)`, `(?<!…)`)'))
    if (this.next(/\?[ims-]+:/)) return refuse(PATTERNS.syntax('flags for a part of it'))
    let named: string | undefined
    const group = !this.eat('?:')
    if (group) {
      named = this.next(/\?<([^>]+)>/)?.[1]
      this.names.push(named)
    }
    const kept = group && this.looks.groups
    const piece = this.choice()
    this.eat(')')
    return {
      ...piece,
      rust: `${kept ? '(' : '(?:'}${piece.rust})`,
      group: kept || piece.group,
      size: piece.size + (kept ? 2 : 0),
    }
  }

  private character(): Piece {
    const atom = this.atom()
    const code = atom.codePointAt(0) ?? 0
    const plain = atom.length === 1 && !isHalf(code) && atom !== '.' && !this.flags.includes('i')
    const ranges: readonly Range[] = plain ? [[code, code]] : rangesOf(atom, this.flags)
    return {
      rust: classOf(ranges),
      empty: false,
      unsure: false,
      group: false,
      // One half of an emoji written out is followed by the other.
      half: !this.whole && atom.length > 1 | Number(atom === '.') && ranges.some(isHalfRange),
      size: 1 + Math.ceil(ranges.length / 4),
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
          ? /[pP]\{[^}]*\}|u\{[^}]*\}|uD[89AB][0-9A-F]{2}\\uD[C-F][0-9A-F]{2}|u[\dA-Fa-f]{4}|x[\dA-Fa-f]{2}|c[A-Za-z]|[^]/
          : /u[\dA-Fa-f]{4}|x[\dA-Fa-f]{2}|c[A-Za-z]|0[0-7]*|[^]/,
      )
      const name = known?.[0] ?? ''
      if (name === 'c' || /^0./.test(name)) refuse(PATTERNS.syntax(`\`\\${name}\``))
      return `\\${name}`
    }
    if (source[this.at] === '[')
      return this.next(/\[(?:\\[^]|[^\]\\])*\]/)?.[0] ?? refuse(PATTERNS.syntax('an open class'))
    const point = String.fromCodePoint(source.codePointAt(this.at) ?? 0)
    const one = whole ? point : (source[this.at] ?? '')
    this.at += one.length
    return /^[\]{}/]$/.test(one) ? `\\${one}` : one
  }
}

/** The pattern `source` with `flags` in the syntax of the Rust runtime. Throws an `Unmatched` for one that has none. */
export function translate(source: string, flags: string, looks: Looks): Translated {
  const flag = /[vyd]/.exec(flags)?.[0]
  if (flag) refuse(PATTERNS.flag(flag))
  const reader = new Reader(source, flags, looks)
  const piece = reader.all()
  if (flags.includes('m') && reader.lines) refuse(PATTERNS.flag('m'))
  if (piece.half && looks.pieces) refuse(PATTERNS.half())
  return { rust: piece.rust, groups: reader.names, halves: !flags.includes('u') }
}
