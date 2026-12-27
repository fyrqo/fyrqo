/** What a Rust build says of regular expressions. */
import { inModule, refused } from '../../targets/rule.ts'

const IN =
  '`.test()`, `.exec()`, `.match()`, `.matchAll()`, `.replace()`, `.replaceAll()`, `.search()` and `.split()`'

export const PATTERNS = {
  syntax: refused(
    'a look ahead or behind, `\\1`, and other parts of a regular expression that need more than one look at the text',
    'const a = text.match(/(?<=a)b/g)',
    (what: string) =>
      `This regular expression has ${what}, which the Rust build can't match as JavaScript does: it reads a text once, so that none takes long.`,
  ),
  flag: refused(
    'regular expressions with the flags `v`, `y` and `d`, and `^` or `$` with the flag `m`',
    'const a = /a/y.test(text)',
    (flag: string) =>
      flag === 'm'
        ? '`^` and `$` with the flag `m` are not portable: go over the lines, `text.split(/\\r?\\n/)`.'
        : `A regular expression with the flag \`${flag}\` is not portable.`,
  ),
  half: refused(
    'a regular expression that may cut an emoji in two',
    'const a = text.match(/^./g)',
    () =>
      "What this regular expression finds may begin or end in the middle of an emoji, which is two characters without the flag `u`, and a Rust string can't hold half of one. Add the flag: `/^./u`.",
  ),
  large: refused(
    'a regular expression with very large counts',
    'const a = /(?:a{1,1000}){1,1000}/.test(text)',
    () =>
      'This regular expression is too large for the Rust build. Its counts multiply: ask for the `length` of the text instead.',
  ),
  leaves: refused(
    'a regular expression as a value',
    'const list = [/a/, /b/]',
    () =>
      `A regular expression can be used only where it stands, or by the name of a \`const\`, in ${IN}.`,
  ),
  member: refused(
    'other methods and fields of a regular expression',
    'const a = /a/.source',
    (name: string) => `\`.${name}\` of a regular expression is not portable. Use ${IN}.`,
  ),
  made: refused(
    '`new RegExp()` of a text that is known only when the code runs',
    'const a = new RegExp(text).test(text)',
    () =>
      '`new RegExp()` is portable only with texts that are written there. `includes`, `split` and `replaceAll` look for any text.',
  ),
  remembers: refused(
    'a regular expression with a name and the flag `g`, where `.test()` or `.exec()` uses it or another file can',
    inModule('const WORD = /a/g; export const has = (text: string) => WORD.test(text)'),
    (name: string) =>
      `\`${name}\` has the flag \`g\`, so JavaScript keeps in it where the last \`.test()\` or \`.exec()\` stopped, also for the next request. Leave out the \`g\`, or write the expression where it is used.`,
  ),
  found: refused(
    'what `.match()` or `.exec()` gives without the flag `g`, as a value',
    'const found = text.match(/a(b)/); return json({ found })',
    (call: string) =>
      `What \`.${call}()\` gives here is a list with fields of its own, which can't be handed on. Take what you need of it: \`found?.[1]\`, \`const [, first] = found ?? []\`, \`found !== null\`.`,
  ),
  field: refused(
    'other fields of what `.match()` gives',
    'const a = text.match(/a/)?.input',
    (name: string) =>
      name === 'index'
        ? '`.index` is portable where the match has a name: `const found = text.match(…)`. `text.search(…)` gives it too.'
        : `\`.${name}\` of what a regular expression found is not portable. Read \`found[0]\`, a group by its number or as \`found.groups?.name\`, or \`found.index\`.`,
  ),
  every: refused(
    'what `.matchAll()` gives as a value',
    'const all = [...text.matchAll(/a/g)]',
    () =>
      'What `.matchAll()` gives is portable only where something goes over it at once: `for (const found of text.matchAll(…))`, `[...text.matchAll(…)].map((found) => …)`.',
  ),
  noGlobal: refused(
    '`.replaceAll()` and `.matchAll()` without the flag `g`',
    "const a = text.replaceAll(/a/, 'b')",
    (method: string) =>
      `\`.${method}()\` throws for a regular expression without the flag \`g\`: add it.`,
  ),
  replacer: refused(
    'a function given to `.replace()` by its name, and one that takes the named groups as an object',
    'const a = text.replace(/a/g, String)',
    () =>
      'Write the function where it is used, with a parameter for each group: `text.replace(/(\\w)-(\\w)/g, (all, first, second) => second + first)`.',
  ),
}

/** For a target without regular expressions. */
export const NO_PATTERNS = refused(
  'regular expressions',
  inModule('export function f(t: string) { return /a/.test(t) }'),
  () =>
    'Regular expressions are not portable: use string methods (`includes`, `startsWith`, `split`, `replaceAll`).',
)
