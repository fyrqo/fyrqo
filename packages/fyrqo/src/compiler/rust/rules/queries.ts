/** What a Rust build says of `URLSearchParams`. */
import { refused } from '../../targets/rule.ts'

export const QUERIES = {
  leaves: refused(
    'a `URLSearchParams` that leaves the function that uses it',
    'const params = ctx.url.searchParams; return json({ params })',
    () =>
      'A `URLSearchParams` can only be used where it is: it is not passed on, returned or kept elsewhere. Give what is in it: `Object.fromEntries(params)`, `[...params]` or `params.toString()`.',
  ),
  member: refused(
    'other methods of a `URLSearchParams`',
    "const params = new URLSearchParams('b=1&a=2'); params.sort()",
    (name: string) =>
      `\`.${name}()\` of a \`URLSearchParams\` is not portable here. Portable are \`size\`, \`get\`, \`getAll\`, \`has\`, \`toString\` and \`forEach\`, \`set\`, \`append\` and \`delete\` as statements of their own, and \`keys()\`, \`values()\` and \`entries()\` where they are read, as in \`[...]\`.`,
  ),
  ofAddress: refused(
    'changing the `searchParams` of an address',
    "ctx.url.searchParams.set('page', '2')",
    (name: string) =>
      `\`.${name}()\` would change the address as well. Change a copy: \`const params = new URLSearchParams(ctx.url.searchParams)\`.`,
  ),
}
