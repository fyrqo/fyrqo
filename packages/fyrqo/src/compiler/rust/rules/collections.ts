/** What a Rust build says of a `Map` or a `Set`. */
import { type Example, inModule, refused } from '../../targets/rule.ts'

const LIST: Example = {
  in: 'component',
  code: 'export function List({ xs }: { xs: string[] }) { const seen = new Set<string>(); return <ul>{xs.map((x) => { seen.add(x); return <li>{x}</li> })}</ul> }',
}
const COPY = 'Give a copy of what is in it: `[...name]`'

export const COLLECTIONS = {
  leaves: refused(
    'a `Map` or a `Set` that leaves the function it is made in',
    'const seen = new Set(xs); return json({ seen })',
    (name: string, is: string) =>
      `\`${name}\` is a \`${is}\`, which only the function that makes it can use: it can't be passed on, returned or kept elsewhere. ${COPY.replace('name', name)}.`,
  ),
  member: refused(
    'other methods of a `Map` or a `Set`',
    'const seen = new Set(xs); seen.forEach((x, y) => load(x))',
    (is: string, member: string) =>
      `\`.${member}\` of a \`${is}\` is not portable. ${member === 'forEach' ? 'Use `for (const … of …)`.' : `Portable are \`size\`, \`has\`, ${is === 'Map' ? '`get`, `set`' : '`add`'}, \`delete\`, \`clear\`, and \`keys()\`, \`values()\` and \`entries()\` where they are read, as in \`[...]\`.`}`,
  ),
  itself: refused(
    'a `Map` or a `Set` as the result of `set()` or `add()`',
    'const seen = new Set(xs); const same = seen.add(1)',
    (method: string) =>
      `\`.${method}()\` gives the ${method === 'set' ? '`Map`' : '`Set`'} itself, which can't be used here. Call it as a statement of its own.`,
  ),
  ofModule: refused(
    'changing a `Map` or a `Set` of a module',
    inModule('const seen = new Set<string>()\nexport function see(x: string) { seen.add(x) }'),
    (name: string, is: string) =>
      `\`${name}\` is a \`${is}\` of the module, which Rust only reads. Keep what changes in \`ctx.kv\` or in the database: each process has its own copy of \`${name}\` anyway.`,
  ),
  whileRead: refused(
    'changing a `Map` or a `Set` while a loop goes over it',
    'const seen = new Set(xs); for (const x of seen) { seen.delete(x) }',
    (name: string) =>
      `\`${name}\` changes while this loop goes over it. Go over a copy: \`for (const … of [...${name}])\`.`,
  ),
  later: refused(
    'a `Map` or a `Set` in `ctx.defer()`, or in a `computed()` when it changes after that',
    'const seen = new Set(xs); ctx.defer(async () => { await load(seen.size) })',
    (name: string) =>
      `\`${name}\` is used by code that runs later. Take what that needs out of it before: \`const all = [...${name}]\`.`,
  ),
  inPage: refused(
    'changing a `Map` or a `Set` in JSX',
    LIST,
    (name: string) => `\`${name}\` changes inside of JSX. Do that before the JSX.`,
  ),
}
