/**
 * The numbered tags of a sentence, for translators that get words only: they are given the plain sentence, and the
 * words of each element beside it. Where those stand in the translated sentence, the element goes.
 */
import { I18N_MARK_MATCH } from '#config/defaults-i18n'
import { UNESCAPED } from '#config/text'
import { hasSameTags, type PageText } from './page.ts'

/** Translates plain sentences, in order; nothing for one it has no translation for. */
export type Words = (texts: string[]) => Promise<readonly (string | null | undefined)[]>

const TAGS = new RegExp(`(${UNESCAPED}</?\\d+/?>)`)
const LETTERS = /[\p{L}\p{N}\p{M}]/u

interface Element {
  number: number
  /** What a translator is asked for, or what stays as it is. */
  words: string
  kept: boolean
}
interface Plain {
  text: string
  elements: Element[]
}

/**
 * A sentence without its tags, or nothing when an element in it has no words of its own (an image, a line break) or
 * another element in it: then its pieces are translated.
 */
function plainOf({ text, kept }: PageText): Plain | undefined {
  const elements: Element[] = []
  let plain = ''
  let open: { number: number; from: number } | undefined
  for (const part of text.split(TAGS)) {
    const m = /^<(\/?)(\d+)(\/?)>$/.exec(part)
    if (!m) {
      plain += part
      continue
    }
    const number = Number(m[2])
    if (m[3]) {
      const words = kept[number]
      if (!words || open) return undefined
      plain += words
      elements.push({ number, words, kept: true })
    } else if (m[1]) {
      if (!open) return undefined
      elements.push({ number, words: plain.slice(open.from).trim(), kept: false })
      open = undefined
    } else if (open) return undefined
    else open = { number, from: plain.length }
  }
  return elements.every((e) => LETTERS.test(e.words)) ? { text: plain, elements } : undefined
}

interface Word {
  from: number
  to: number
  text: string
}
const wordsIn = (text: string): Word[] =>
  [...text.matchAll(/[\p{L}\p{N}\p{M}]+/gu)].map((m) => ({
    from: m.index,
    to: m.index + m[0].length,
    text: m[0].toLowerCase(),
  }))

/** The end of the word at `at`, where only an ending is left of it. Scripts without blanks have no such end. */
function wordEnd(text: string, at: number): number {
  const rest = /^[\p{L}\p{M}]+/u.exec(text.slice(at))?.[0] ?? ''
  return rest.length <= 3 &&
    !/\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Thai}/u.test(rest)
    ? at + rest.length
    : at
}

/** How much of the longer word both begin with: an ending changes with the sentence around it. */
function likeness(a: string, b: string): number {
  let same = 0
  while (same < a.length && a[same] === b[same]) same++
  return same / Math.max(a.length, b.length)
}

/** Where `words` stand in `text`, also in another grammatical form; nothing when no place is like enough. */
export function placeOf(
  text: string,
  words: string,
  taken: readonly Pick<Word, 'from' | 'to'>[] = [],
): { from: number; to: number } | undefined {
  const isFree = (from: number, to: number) => taken.every((t) => to <= t.from || from >= t.to)
  const exact = text.toLowerCase().indexOf(words.toLowerCase())
  // Lower case can have another length (`İ`): then the places differ, and the words decide.
  if (
    exact >= 0 &&
    text.toLowerCase().length === text.length &&
    isFree(exact, exact + words.length)
  )
    return { from: exact, to: wordEnd(text, exact + words.length) }
  const asked = wordsIn(words)
  const there = wordsIn(text)
  let best: { from: number; to: number } | undefined
  let most = I18N_MARK_MATCH
  for (let i = 0; i + asked.length <= there.length; i++) {
    const [first, last] = [there[i], there[i + asked.length - 1]]
    if (!first || !last || !isFree(first.from, last.to)) continue
    const like =
      asked.reduce((sum, w, n) => sum + likeness(w.text, there[i + n]?.text ?? ''), 0) /
      asked.length
    if (like > most) {
      most = like
      best = { from: first.from, to: last.to }
    }
  }
  return best
}

/** The translated sentence with its elements, or nothing when one has no place in it. */
function placed(
  sentence: string,
  elements: readonly Element[],
  wordsOf: (e: Element) => string | null | undefined,
): string | undefined {
  const at: { from: number; to: number; number: number; kept: boolean }[] = []
  // The longest first: what is short may stand in several places.
  for (const e of [...elements].sort((a, b) => b.words.length - a.words.length)) {
    const words = wordsOf(e)
    const place = words
      ? e.kept
        ? exactly(sentence, words)
        : placeOf(sentence, words.replace(/[.。।]$/u, ''), at)
      : undefined
    if (!place) return undefined
    at.push({ ...place, number: e.number, kept: e.kept })
  }
  let out = ''
  let upTo = 0
  for (const { from, to, number, kept } of at.sort((a, b) => a.from - b.from)) {
    if (from < upTo) return undefined
    const inner = sentence.slice(from, to)
    out += `${sentence.slice(upTo, from)}${kept ? `<${number}/>` : `<${number}>${inner}</${number}>`}`
    upTo = to
  }
  return out + sentence.slice(upTo)
}
const exactly = (text: string, words: string) => {
  const from = text.indexOf(words)
  return from < 0 ? undefined : { from, to: from + words.length }
}

/** The texts between the tags, each of them for itself: what is left when an element finds no place. */
const piecesOf = (text: string): string[] =>
  text.split(TAGS).filter((p) => LETTERS.test(p) && !p.match(/^<\/?\d+\/?>$/))

/** Translates sentences with tags by a translator of plain ones. No element is ever lost: then the sentence is. */
export async function translateMarked(
  texts: readonly PageText[],
  translate: Words,
): Promise<(string | undefined)[]> {
  const plains = texts.map(plainOf)
  const first = await once(
    plains.flatMap((p) =>
      p ? [p.text, ...p.elements.flatMap((e) => (e.kept ? [] : [e.words]))] : [],
    ),
    translate,
  )
  const done = plains.map((p, i) => {
    const sentence = p && first.get(p.text)
    const out = sentence
      ? placed(sentence, p.elements, (e) => (e.kept ? e.words : first.get(e.words)))
      : undefined
    return out !== undefined && hasSameTags(texts[i]?.text ?? '', out) ? out : undefined
  })
  const left = texts.filter((_, i) => done[i] === undefined)
  if (!left.length) return done
  const second = await once(
    left.flatMap((t) => piecesOf(t.text).map((p) => p.trim())),
    translate,
  )
  return texts.map((t, i) => {
    if (done[i] !== undefined) return done[i]
    let whole = true
    const out = t.text
      .split(TAGS)
      .map((p) => {
        if (!LETTERS.test(p) || /^<\/?\d+\/?>$/.test(p)) return p
        const words = second.get(p.trim())
        if (!words) whole = false
        return p.replace(p.trim(), () => words ?? '')
      })
      .join('')
    return whole ? out : undefined
  })
}

/** Asks for each text once. */
async function once(texts: string[], translate: Words): Promise<Map<string, string>> {
  const all = [...new Set(texts)]
  const found = new Map<string, string>()
  if (!all.length) return found
  const answers = await translate(all)
  all.forEach((text, i) => {
    const answer = answers[i]?.trim()
    if (answer) found.set(text, answer)
  })
  return found
}
