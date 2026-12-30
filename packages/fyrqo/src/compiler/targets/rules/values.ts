/** What portable code can't have of values: methods, dates, numbers, iteration, promises and errors. */
import { inHooks, inModule, internal, mistake, type Refusal, type Rule, refused } from '../rule.ts'

const DATE =
  'Portable are `Date.now()`, `Date.UTC(…)` and `new Date(value).toISOString()`, and a `const` that holds `new Date()`, or `new Date(…)` of a number or of a text that stands in the code, with `.getTime()`, the `.getUTC…()` methods, `end - start` and `start < end`.'

const itself = (instead: string): string =>
  `it changes the array itself, which the Rust build does not do. Make a new array: ${instead}.`

/** What to write instead of a method that is not portable, and what it is called on in the example. */
const METHODS: readonly (readonly [name: string, instead: string, example: string])[] = [
  ['copyWithin', itself('`[...xs.slice(0, i), ...]`'), 'xs.copyWithin(0, 1)'],
  ['fill', itself('`xs.map(() => value)`'), 'xs.fill(0)'],
  [
    'findLast',
    'without the position of the item it works. Or search the reversed copy: `[...xs].reverse().find(…)`.',
    'xs.findLast((x, i) => x > i)',
  ],
  ['forEach', 'use `for (const x of xs) { … }`.', 'xs.forEach((x) => x)'],
  [
    'getAll',
    'the Rust server keeps the first value of each name, so give every field a name of its own.',
    "(await ctx.request.formData()).getAll('tag')",
  ],
  ['has', 'ask for the value: `form.get(name) !== null`, `xs.includes(x)`.', 'xs.has(1)'],
  ['hasOwnProperty', 'ask for the key: `Object.keys(o).includes(key)`.', "o.hasOwnProperty('a')"],
  ['pop', itself('`xs.slice(0, -1)`, and read the last item as `xs[xs.length - 1]`'), '[xs.pop()]'],
  ['push', itself('`xs = [...xs, item]`'), '[xs.push(4)]'],
  [
    'reduceRight',
    'without the position of the item it works. Or reduce the reversed copy: `[...xs].reverse().reduce(…)`.',
    'xs.reduceRight((a, b, i) => a + b * i, 0)',
  ],
  ['shift', itself('`xs.slice(1)`, and read the first item as `xs[0]`'), '[xs.shift()]'],
  ['splice', itself('`[...xs.slice(0, i), ...xs.slice(i + 1)]`'), '[xs.splice(0, 1)]'],
  ['substr', 'use `slice` or `substring`.', 'text.substr(1)'],
  ['toLocaleDateString', 'use `date()` of `fyrqo/fmt`.', 'o.a.toLocaleDateString()'],
  ['toLocaleString', 'use `number()` or `date()` of `fyrqo/fmt`.', 'n.toLocaleString()'],
  ['unshift', itself('`xs = [item, ...xs]`'), '[xs.unshift(4)]'],
]

const methodRules = new Map(
  METHODS.map(([name, instead, example]) => [
    name,
    refused(
      `\`.${name}()\``,
      `const a = ${example}`,
      () => `\`.${name}()\` is not portable: ${instead}`,
    ),
  ]),
)

export const VALUES = {
  method: refused(
    'other methods of strings, lists and numbers',
    'const a = text.normalize()',
    (name: string) => `\`.${name}()\` is not portable.`,
  ),
  promiseMethod: refused(
    '`.then()`, `.catch()` and `.finally()`',
    'const a = twice(n).then((x) => x)',
    (name: string, instead: string) => `\`.${name}()\` is not portable: ${instead}`,
  ),
  iterator: refused(
    'an iterator kept as a value',
    'const a = xs.keys()',
    (name: string) =>
      `\`.${name}()\` gives an iterator, which is portable in \`for…of\`, in \`const [a, b] = …\` and in \`[...xs.${name}()]\`, which makes an array of it.`,
  ),
  changesArray: refused(
    '`.reverse()` of a list that has a name',
    'const a = xs.reverse()',
    (name: string) =>
      `\`.${name}()\` changes the array itself, for everybody who holds it, which the Rust build does not do. Call it on a copy: \`[...xs].${name}()\`.`,
  ),
  sortOrder: refused(
    'a `sort` by something else than numbers or texts',
    'const a = [...xs].sort((a, b) => (a > b ? 1 : 0))',
    () =>
      'Sort by numbers of the items, `(a, b) => a.price - b.price || b.id - a.id`, or by texts, `(a, b) => (a.name < b.name ? -1 : 1)`. What JavaScript makes of a comparison that is no order depends on the engine.',
  ),
  get: refused(
    '`.get()` of other values than forms, headers and `searchParams`',
    "const a = o.get('a')",
    () =>
      "`.get()` is portable on a form, on `searchParams` and on headers, called where they are read: `const form = await ctx.request.formData()`, then `form.get('name')`. A function of yours that takes one says so: `(form: FormData)`. Read a field of an object as `o[name]`.",
  ),
  formFields: refused(
    'the fields of a form other than by `form.get(name)`',
    'const form = await ctx.request.formData(); const a = form.email',
    () =>
      "A form's fields are read by name in portable code: `form.get(name)`. A FormData has no members for them, and going through all of its fields is not portable.",
  ),
  text: refused(
    '`.text()` of other values than a request, a stored file and a posted file',
    'const a = await o.text()',
    () =>
      '`.text()` is portable in three places, each awaited: `await ctx.request.text()`, `(await ctx.files.get(key))?.text()`, and a file of a posted form where it was read (`const file = form.get(name)`, then `await file.text()`).',
  ),
  bytes: refused(
    'the bytes of a body or an uploaded file',
    'const a = await o.arrayBuffer()',
    (name: string) =>
      `\`.${name}()\` is not portable: a body or an uploaded file is read as text in portable code (\`await file.text()\`). Read bytes in a \`rust:\` function.`,
  ),
  splitCharacters: refused(
    "`split('')`",
    "const a = text.split('')",
    () =>
      "`split('')` cuts a character outside the Basic Multilingual Plane (an emoji, for one) into two halves, which a Rust string can't hold. Split into characters with `[...text]`, which both runtimes read by code point.",
  ),
  date: refused(
    '`new Date()` as a value',
    'const now = [new Date()]',
    () => `A date is no value in compiled code. ${DATE}`,
  ),
  dateMethod: refused(
    'other functions of `Date`',
    'const a = Date.parse(text)',
    (name: string) => `\`${name}()\` is not portable. ${DATE}`,
  ),
  dateLocal: refused(
    'the parts of a date in the zone of the server',
    'const a = new Date().getDay()',
    (name: string) =>
      `\`.${name}()\` counts in the server's time zone, which the Rust runtime does not know: use \`.${name.replace('get', 'getUTC')}()\`, or \`date()\` of \`fyrqo/fmt\` with a \`timeZone\`.`,
  ),
  dateParts: refused(
    '`new Date(year, month, …)`',
    'const a = new Date(2026, 0).toISOString()',
    () =>
      '`new Date()` takes one argument in portable code: `new Date(year, month, …)` is local time, which the Rust runtime does not know. Pass a number of milliseconds or an ISO date (`2026-12-12T09:45:30Z`).',
  ),
  dateOffset: refused(
    'a date text without an offset',
    "const a = new Date('2026-12-12T10:00').toISOString()",
    (text: string) =>
      `\`new Date('${text}')\` has no offset, so JavaScript reads it in the server's local time zone, which the Rust runtime does not know: add \`Z\` for UTC or an offset such as \`+05:30\`.`,
  ),
  dateText: refused(
    'a date text in another format than ISO',
    "const a = new Date('12 Dec 2026').toISOString()",
    (text: string) =>
      `\`new Date('${text}')\`: portable code reads the ECMAScript date-time string format (\`2026-12-12\`, \`2026-12-12T09:45:30.000Z\`, \`2026-12-12T15:15:30+05:30\`); JavaScript engines read other text each their own way.`,
  ),
  dateInvalid: mistake(
    'a date that does not exist',
    "const a = new Date('2026-13-01').toISOString()",
    (text: string) =>
      `\`new Date('${text}')\` is an Invalid Date: \`toISOString()\` throws a RangeError.`,
  ),
  random: refused(
    '`Math.random()`',
    'const a = Math.random()',
    () => '`Math.random()` is not portable (results would differ between runtimes).',
  ),
  objectNotIterable: mistake(
    'iterating over an object',
    'for (const x of { a: 1 }) {}',
    () =>
      'An object is not iterable: loop over `Object.keys(…)`, `Object.values(…)` or `Object.entries(…)`.',
  ),
  valueNotIterable: mistake(
    'iterating over a number, `true` or `null`',
    'for (const x of 3) {}',
    (value: string) => `\`${value}\` is not iterable.`,
  ),
  callbackForm: refused(
    'a callback that is not written in place',
    'const a = xs.map(o.twice)',
    (method: string) =>
      `\`.${method}()\` needs a function that is written there or has a name of its own, and that waits for nothing: \`xs.${method}((x) => …)\`.`,
  ),
  asyncCallback: refused(
    'async callbacks of list methods',
    'const a = xs.filter(async (x) => x)',
    () => 'Async callbacks are not portable.',
  ),
  reduceStart: refused(
    '`.reduce()` without a first value',
    'const a = xs.reduce((a, b) => a + b)',
    () => '`.reduce()` needs an initial value to be portable.',
  ),
  callbackMethod: internal(
    'another method with a callback',
    (method: string) => `\`.${method}()\` is not portable.`,
  ),
  inherited: refused(
    'members every JavaScript value has, read without a call',
    'const a = o.constructor',
    (name: string) =>
      `\`${name}\` is there on every value in JavaScript, and not in portable code, which reads the fields a value has of its own.`,
  ),
  notWaited: refused(
    'a call of an async function that nothing waits for',
    'load()',
    (name: string) =>
      `Nothing waits for \`${name}()\` here. JavaScript goes on without it, and the Rust server can't: write \`await ${name}(…)\`. Work that goes on after the answer is \`ctx.defer(${name}(…))\`, data that a page streams is \`defer(${name}(…))\`, and several run at once in \`await Promise.all([…])\`.`,
  ),
  cannotWait: refused(
    'a call of an async function where nothing can wait',
    inModule('const load = async () => 1\nexport const first = load()'),
    (name: string) =>
      `\`${name}()\` is async, and nothing can wait for it here: write \`await ${name}(…)\` in an \`async\` function. What a constant of the module would wait for, load in the function that uses it.`,
  ),
  member: refused(
    'members of a value from Fyrqo that only JavaScript servers have',
    'const a = ctx.url.hash',
    (member: string, what: string, has: string) =>
      `\`${member}\` of ${what} is not portable: the Rust runtime has ${has}.`,
  ),
  memberName: refused(
    'a computed member of a value from Fyrqo',
    'const a = ctx.url[text]',
    () => 'Read this value by the name of its member: a computed one is not portable.',
  ),
  notCopied: refused(
    'passing on what a hook gets',
    inHooks('const f = (a) => a\nexport function onStart(app) { f(app) }'),
    (name: string) =>
      `\`${name}\` can't be passed on: use it where you need it, and pass on what its members give.`,
  ),
} as const

/** Why the method `name` stops the build. */
export const notPortableMethod = (name: string): Refusal =>
  methodRules.get(name)?.() ?? VALUES.method(name)

/** Members JavaScript gives every value, and Rust none. */
export const INHERITED: ReadonlySet<string> = new Set([
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
  '__proto__',
  'constructor',
  'hasOwnProperty',
  'isPrototypeOf',
  'propertyIsEnumerable',
  'toLocaleString',
  'toString',
  'valueOf',
])

/** Why `value.name` can't be read, when JavaScript has a function there and Rust nothing. */
export const inherited = (name: string): Refusal | undefined =>
  INHERITED.has(name) ? VALUES.inherited(name) : undefined

/** The build error for a call of `name` that nothing waits for. `inAsync`: the code around it could wait. */
export const notWaitedFor = (name: string, inAsync: boolean): Refusal =>
  inAsync ? VALUES.notWaited(name) : VALUES.cannotWait(name)

export const methodRuleList = (): Rule[] => [...methodRules.values()].map(({ rule }) => rule)
