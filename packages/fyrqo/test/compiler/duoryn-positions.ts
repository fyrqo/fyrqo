/** What code asks of the positions in a text, and of its letters, over the texts where JavaScript and others differ. */

/** With characters of each size in bytes and in units, some of which another begins or ends with. */
export const TEXTS = [
  '',
  'a',
  'ab ba',
  'aaaaaaaaaaaaaaaaab',
  'é',
  'aé日b',
  '🎉',
  '🎉🎈a🎉',
  'a👨‍👩‍👧b',
  '\ue000\uffff𐀀',
  'İßŉﬁ',
  'ΑΣ ΑΣΑ Σ',
  'e\u0301E\u0301',
  'ǅǆDž',
  '\ufffd',
  '𐐀𐐨',
  '日本語のテキスト',
  'x'.repeat(40),
  `${'y'.repeat(23)}é`,
]
/** The last three stand for the numbers that JSON has no text for. */
const NUMBERS = [0, 1, 2, 3, 5, -1, -2, 0.5, 1.9, -0.5, 100, 1e21, -1e21, 901, 902, 903]

/** Each gives one thing that it takes from the text, so it is half of a character just when a cut went through one. */
const OF_NUMBER = [
  't.slice(n)',
  't.slice(0, n)',
  't.slice(n, 4)',
  't.slice(undefined, n)',
  't[n] ?? null',
  't[n + 1] ?? null',
]
const OF_TEXT = [
  't.padStart(6, u)',
  't.padEnd(7, u)',
  't.padStart(3)',
  't.padEnd(3, "")',
  't.padEnd(9, "-+")',
  't.padStart(0, u)',
]
/** These never have a half, whatever the text is. */
const SURE = [
  't.length',
  't.length === u.length',
  't.length - 1',
  't.toUpperCase()',
  't.toLowerCase()',
  't.indexOf(u)',
  't.indexOf(u, n)',
  't.includes(u, n)',
  't.startsWith(u, n)',
  't.endsWith(u, n)',
  't < u',
  't > u',
  't <= u',
  't >= u',
  '[t, u, "\\uffff", "𐀀", "b", "a"].sort()',
  '[t, u].sort((a, b) => a.length - b.length)',
  't[n] === "a"',
  't[n] !== "é🎉"',
  '"é" === t[n]',
  't[n] === ""',
  't[0] === undefined',
  'counted(t)',
  '"abc"[n] ?? null',
  '"abcdef".slice(n)',
  'ALPHABET[n] ?? null',
  'ALPHABET.length + WIDE.length',
  '"\\uffff" < t',
]

const written = (name: string, list: readonly string[]): string =>
  list
    .map(
      (code, i) =>
        `export const ${name}${i} = (t: string, u: string, at: number) => { const n = real(at); return ${code} }`,
    )
    .join('\n')

export const POSITIONS = `
const real = (n: number): number => (n === 901 ? 1 / 0 : n === 902 ? -1 / 0 : n === 903 ? 0 / 0 : n)
const ALPHABET = 'ABCDEFGHIJ'
const WIDE = 'é🎉'
const before = (t: string, n: number): boolean => {
  const c = t[n]
  return c !== undefined && c >= '0' && c <= 'z'
}
/** Counts the letters by their position, which Duoryn has to count once for all turns. */
const counted = (t: string): number[] => {
  let small = 0
  let spaces = 0
  let others = 0
  for (let i = 0; i < t.length; i++) {
    if (t[i] === ' ') spaces++
    else if (t[i] === 'a' || t[i] === 'b') small++
    else others++
  }
  return [small, spaces, others]
}
${written('number', OF_NUMBER)}
${written('text', OF_TEXT)}
${written('sure', SURE)}
/** What a variable holds may go anywhere, and an emoji begins with half of itself. */
export const kept = (t: string, u: string, n: number) => [before(t, n), t[0] === '🎉']
/** Puts the letters together again, which gives the text back in JavaScript alone when it has an emoji. */
export const copied = (t: string, u: string) => {
  let out = ''
  for (let i = 0; i < t.length; i++) if (t[i] !== u) out += t[i]
  return out
}
/** No \`catch\` gets what is no error of the app. */
export const caught = (t: string) => {
  try {
    try {
      return \`\${head(t, 1)}!\`
    } catch (e) {
      return \`inner \${(e as Error).message}\`
    }
  } catch {
    return 'outer'
  }
}
const head = (t: string, n: number): string => {
  if (t === 'a') throw new Error('one')
  return t.slice(0, n)
}
export const mapped = (t: string) => t.split(' ').map((word) => head(word, 2)).join('-')
`

const all = (list: readonly unknown[], name: string): string[] => list.map((_, i) => `${name}${i}`)

/** The functions whose result is half of a character when a cut went through one, and those that have none. */
export const CUTTING = [...all(OF_NUMBER, 'number'), ...all(OF_TEXT, 'text')]
export const WHOLE = all(SURE, 'sure')
export const OTHERS = ['kept', 'copied', 'caught', 'mapped']

/** The arguments of all calls. */
export const ARGUMENTS: readonly (readonly [string, string, number])[] = TEXTS.flatMap((t, i) =>
  [...new Set(['', 'a', '🎉', 'é', TEXTS[(i * 7 + 3) % TEXTS.length] ?? ''])].flatMap((u) =>
    NUMBERS.map((n) => [t, u, n] as const),
  ),
)
