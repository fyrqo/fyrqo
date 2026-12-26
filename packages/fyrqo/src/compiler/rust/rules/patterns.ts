/** What a Rust build says of regular expressions. */
import { inModule, refused } from '../../targets/rule.ts'

const PARTS = 'Take a part out of it as a text: `text.match(/v(\\d+)/)?.[1]`'

export const PATTERNS = {
  syntax: refused(
    'parts of a regular expression that need more than one look at the text',
    "const a = text.replace(/(?<=a)b/, '')",
    (what: string) =>
      `This regular expression has ${what}, which the Rust build can't match: it reads a text once, so that no text takes long.`,
  ),
  flag: refused(
    'the flags `v`, `y`, `d`, and `m` with `^` or `$`',
    'const a = /a/y.test(text)',
    (flag: string) => `A regular expression with the flag \`${flag}\` is not portable.`,
  ),
  half: refused(
    'a regular expression that takes an emoji apart',
    'const a = text.match(/^./)?.[0]',
    () =>
      "This regular expression takes one half of an emoji for a character, and a Rust string can't hold half of one. Add the flag `u`: `/./gu`.",
  ),
  large: refused(
    'a regular expression with very large counts',
    'const a = /(?:a{1,1000}){1,1000}/.test(text)',
    () => 'This regular expression is too large for the Rust build: its counts multiply.',
  ),
  leaves: refused(
    'a regular expression as a value',
    'const list = [/a/, /b/]',
    () =>
      'A regular expression can be used only where it stands or by the name of a `const`, in `.test()`, `.match()`, `.replace()`, `.replaceAll()`, `.search()` and `.split()`.',
  ),
  member: refused(
    'other methods and fields of a regular expression',
    'const a = /a/.source',
    (name: string) =>
      `\`.${name}\` of a regular expression is not portable. Use \`.test(text)\`, or \`text.match()\`, \`text.replace()\`, \`text.search()\` and \`text.split()\`.`,
  ),
  made: refused(
    '`new RegExp()` of a text known only when the code runs',
    'const a = new RegExp(text).test(text)',
    () =>
      '`new RegExp()` is portable only with texts written in the code. `includes`, `split` and `replaceAll` look for any text.',
  ),
  remembers: refused(
    '`.test()` and `.exec()` with the flag `g` on a named regular expression',
    inModule('const WORD = /a/g\nexport const has = (text: string) => WORD.test(text)'),
    (method: string) =>
      `\`.${method}()\` of a regular expression with the flag \`g\` goes on where the last call stopped, also in the next request. Leave out the \`g\`.`,
  ),
  found: refused(
    'what `.match()` gives as a value',
    'const found = text.match(/a(b)/); return json({ found })',
    () =>
      `What \`.match()\` gives without the flag \`g\` is a list with fields of its own, which can't be handed on. ${PARTS}, or \`const [, major] = text.match(/v(\\d+)/) ?? []\`.`,
  ),
  noGlobal: refused(
    '`.replaceAll()` and `.matchAll()` without the flag `g`',
    "const a = text.replaceAll(/a/, 'b')",
    (method: string) => `\`.${method}()\` throws for a regular expression without the flag \`g\`.`,
  ),
  replacer: refused(
    'some functions given to `.replace()`',
    'const a = text.replace(/a/g, String)',
    () =>
      'Write the function where it is used, with a parameter for each thing it needs: `text.replace(/(\\w)-(\\w)/g, (all, first, second) => second + first)`. The named groups in one object are not portable.',
  ),
}
