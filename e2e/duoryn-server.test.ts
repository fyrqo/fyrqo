/**
 * What a server in Duoryn does itself, against the same functions in TypeScript and the fixtures that the Rust server has
 * too: addresses, routes, JSON, queries and the checks of schemas. Skipped without the compiler (`FYRQO_DUORYN`).
 */
import { afterAll, expect, test } from 'bun:test'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { queryCall } from '../packages/fyrqo/src/cli/duo-runner.ts'
import { partsOf } from '../packages/fyrqo/src/cli/duo-server.ts'
import { checksOf } from '../packages/fyrqo/src/cli/validator-code.ts'
import { duorynCheck, fits, hasNoCheck } from '../packages/fyrqo/src/cli/validator-duoryn.ts'
import { text } from '../packages/fyrqo/src/compiler/duoryn/names.ts'
import { queryValues } from '../packages/fyrqo/src/openapi/fields.ts'
import { patternIssue } from '../packages/fyrqo/src/openapi/portable.ts'
import { FORMATS, validate } from '../packages/fyrqo/src/openapi/validate.ts'
import { byPrecedence, createMatcher } from '../packages/fyrqo/src/router/match.ts'
import { randomOf } from '../packages/fyrqo/test/compiler/duoryn-random.ts'
import { COMPILER } from '../packages/fyrqo/test/compiler/duoryn-run.ts'

const root = resolve(import.meta.dir, '..')
const folder = mkdtempSync(join(tmpdir(), 'fyrqo-duo-server-'))
afterAll(() => rmSync(folder, { recursive: true, force: true }))

const fixture = (name: string) =>
  JSON.parse(readFileSync(join(root, `crates/fyrqo/tests/fixtures/${name}.json`), 'utf8'))

/** Writes a value whose texts are as JSON has them, and its numbers by their digits. */
const SHOW = `
fn fieldsOf(names: List<Text>, values: List<Json>) -> Text {
    var out = emptyList<Text>()
    for i in 0..names.len { out.push(toJson(names[i]) + ":" + show(values[i])) }
    return "{" + out.join(",") + "}"
}

fn show(value: Json) -> Text {
    return match value {
        Missing { "undefined" }
        Null { "null" }
        Flag(on) { if on { "true" } else { "false" } }
        Number(x) { if x - x == 0.0 { floatText(x) } else { "null" } }
        Word(word) { toJson(word) }
        Items(items) { "[" + items.map(i => show(i)).join(",") + "]" }
        Fields(names, values) { fieldsOf(names, values) }
    }
}
`

/** The lines that a program with the server's own part prints. */
function printed(name: string, code: string): string[] {
  const dir = join(folder, name)
  mkdirSync(dir)
  copyFileSync(
    join(root, 'packages/fyrqo/src/compiler/duoryn/server/server.duo'),
    join(dir, 'server.duo'),
  )
  writeFileSync(
    join(dir, 'main.duo'),
    `use server\n${code.includes('pattern(') ? 'use pattern\n' : ''}${SHOW}\n${code}`,
  )
  const command = /\.[cm]?js$/.test(COMPILER ?? '') ? [process.execPath] : []
  const run = Bun.spawnSync([...command, COMPILER ?? '', 'run', join(dir, 'main.duo')])
  expect(run.stderr.toString() + (run.success ? '' : run.stdout.toString())).toBe('')
  return run.stdout.toString().trimEnd().split('\n')
}

const lists = (all: readonly string[]): string => `[${all.map(text).join(', ')}]`

test.skipIf(!COMPILER)('a path finds its route, with the parameters', () => {
  const { patterns, matches } = fixture('routes')
  const sorted: string[] = [...patterns].sort(byPrecedence)
  const parts = sorted.map(partsOf)
  const random = randomOf(5)
  const words = [
    'blog',
    'new',
    'docs',
    'edit',
    'pricing',
    'users',
    'posts',
    'shop',
    'catalog',
    'books',
    'x',
    'a%20b',
    '%E0',
    '%2F',
    'é',
    '[name].txt',
    'files',
    '',
  ]
  const paths: string[] = [
    ...matches.map(({ path }: { path: string }) => path),
    ...Array.from(
      { length: 1500 },
      () =>
        `/${Array.from({ length: Math.floor(random() * 5) }, () => words[Math.floor(random() * words.length)]).join('/')}`,
    ),
  ]
  const got = printed(
    'routes',
    `const ROUTES: List<List<Part>> = [${parts.map((p) => p.parts).join(', ')}]
const PATHS: List<Text> = ${lists(paths)}
fn main() {
    for path in PATHS {
        match matchPath(ROUTES, path) {
            Err(_reason) { print("malformed") }
            Ok(found) { match found {
                None { print("none") }
                Some(at) { print(intText(at.route) + " [" + at.params.map(p => match p { Some(t) { toJson(t) } None { "null" } }).join(",") + "]") }
            } }
        }
    }
}`,
  )
  const match = createMatcher(sorted.map((pattern) => ({ id: pattern, pattern, layouts: [] })))
  const wants = paths.map((path) => {
    try {
      const found = match(path)
      if (!found) return 'none'
      const at = sorted.indexOf(found.route.pattern)
      return `${at} ${JSON.stringify(parts[at]?.names.map((name) => found.params[name] ?? null))}`
    } catch {
      return 'malformed'
    }
  })
  expect(got).toEqual(wants)
})

test.skipIf(!COMPILER)('an address is read as `new URL()` does, and loses its last slash', () => {
  const slashes = fixture('trailing-slash').filter(({ mode }: { mode: string }) => mode === 'never')
  const paths = [
    '/',
    '/a/../b',
    '/a/./b/',
    '/../..',
    '/a/..',
    '/a/.',
    '/%2e%2E/x',
    '/a%2fb',
    '/%61%7e',
    '/a\\b',
    '/..a/.b',
    '/%zz',
    '/a//..//b',
  ]
  const got = printed(
    'paths',
    `fn main() {
    for path in ${lists(paths)} { print(webPath(path)) }
    for path in ${lists(slashes.map(({ path }: { path: string }) => path))} { print(withoutSlash(path).getOr("null")) }
}`,
  )
  const normal = (path: string): string =>
    new URL(path, 'http://a').pathname.replace(/%[0-9a-f]{2}/gi, (e) => {
      const c = String.fromCharCode(Number.parseInt(e.slice(1), 16))
      return /[a-z0-9._~-]/i.test(c) ? c : e.toUpperCase()
    })
  expect(got).toEqual([
    ...paths.map(normal),
    ...slashes.map(({ out }: { out: { redirect: string } | null }) => out?.redirect ?? 'null'),
  ])
})

test.skipIf(!COMPILER)('JSON is what `JSON.parse` takes', () => {
  const texts = [
    '1',
    '-0',
    '01',
    '1.',
    '.5',
    '1e5',
    '1e+',
    '-',
    '1E400',
    '"a"',
    '"\\u00e9\\n"',
    '"\\x"',
    '"a\tb"',
    '"\u007f"',
    "'a'",
    '[1,2]',
    '[1,]',
    '[,1]',
    '[ ]',
    '{}',
    '{"a":1,"a":2}',
    '{"a":1,}',
    '{a:1}',
    ' \n\t{"b":[{"c":null}]} ',
    'true',
    'tru',
    'nul',
    '',
    ' ',
    '1 2',
    '[1',
    '{"a"',
    '{"a":}',
    '"\\ud83d\\ude00"',
    '"é😀"',
    '\u00a01',
    '1.5e-7',
    '123456789012345678901234567890',
    '[[[[[]]]]]',
    '{"":0}',
    '"\\/"',
    '{"b":1,"a":2,"b":3}',
  ]
  const got = printed(
    'json',
    `fn main() { for t in ${lists(texts)} { match readJson(t.asBytes()) { Ok(v) { print(show(v)) } Err(_e) { print("no") } } } }`,
  )
  const read = (json: string): 'no' | { is: unknown } => {
    try {
      const is: unknown = JSON.parse(json)
      return { is: is === Infinity ? null : is }
    } catch {
      return 'no'
    }
  }
  const shown = (line: string): 'no' | { is: unknown } =>
    line === 'no' ? line : { is: JSON.parse(line) }
  // A number without an end has no JSON: both sides write it as `null`.
  expect(got.map(shown)).toEqual(texts.map(read))
})

const SCHEMAS: Record<string, unknown>[] = [
  { type: 'string', pattern: '^[a-z]+$', minLength: 2 },
  { type: 'string', format: 'email', maxLength: 3 },
  { type: 'array', items: { type: ['string', 'null'], format: 'date' } },
  { type: 'object', properties: { a: { type: 'string', pattern: '\\d', format: 'other' } } },
  { type: 'string', minLength: 1, maxLength: 3 },
  { type: 'integer', minimum: 0, maximum: 100 },
  { type: 'number', exclusiveMinimum: 0, exclusiveMaximum: 1e21 },
  { type: ['boolean', 'null'] },
  { type: ['number', 'null'] },
  { enum: ['a', 1, null, { x: [1] }] },
  { type: 'string', enum: ['a', 'b'] },
  { const: { b: 1, a: 'x' } },
  { type: 'array', items: { type: 'integer' }, minItems: 1, maxItems: 3 },
  { type: 'array' },
  { anyOf: [{ type: 'integer' }, { type: 'array', items: { type: 'string' } }] },
  {},
  {
    type: 'object',
    properties: {
      a: { type: 'string', minLength: 2 },
      b: { type: 'integer', default: 7 },
      c: {
        type: 'array',
        items: { type: 'object', properties: { x: { type: 'number' } }, required: ['x'] },
      },
      d: { type: 'boolean', default: true },
    },
    required: ['a'],
  },
  { type: 'object', properties: { a: { type: 'integer' } }, additionalProperties: false },
  {
    type: 'object',
    properties: { a: { type: 'integer' } },
    additionalProperties: { type: 'string' },
  },
  // Several schemas for one value, and named ones.
  {
    type: 'object',
    properties: { a: { $ref: '#/$defs/short' }, b: { $ref: '#/$defs/short' }, x: false, c: true },
    $defs: { short: { type: 'string', maxLength: 2 } },
  },
  { allOf: [{ properties: { a: { default: 'ab' } } }, { properties: { a: { minLength: 2 } } }] },
  { allOf: [{ type: 'array', items: { type: 'integer' } }, { maxItems: 2 }, { minItems: 5 }] },
  { oneOf: [{ type: 'number' }, { type: 'integer', minimum: 2 }, { type: 'null' }] },
  {
    oneOf: [
      { type: 'object', required: ['a', 'x'] },
      { type: 'object', required: ['b'] },
    ],
  },
  { type: ['integer', 'null'], anyOf: [{ minimum: 2 }, { type: 'null' }], not: { const: 100 } },
  { not: { type: ['object', 'array'] }, minLength: 1 },
]

test.skipIf(!COMPILER)('a check finds the same issues, and gives the same value', () => {
  const random = randomOf(23)
  const pick = <T>(all: readonly T[]): T => all[Math.floor(random() * all.length)] as T
  const plain = [
    '',
    'a',
    'ab',
    'abcd',
    '😀😀',
    '1',
    '1.',
    '.5',
    '-2',
    '1e3',
    'true',
    'on',
    'false',
    0,
    1,
    -1,
    1.5,
    100,
    101,
    1e21,
    2 ** 53,
    true,
    false,
    null,
    { b: 1, a: 'x' },
    { a: 'x', b: 1 },
    { x: [1] },
  ]
  const value = (depth: number): unknown => {
    const kind = random()
    if (depth === 0 || kind < 0.4) return pick(plain)
    if (kind < 0.65) return Array.from({ length: Math.floor(random() * 5) }, () => value(depth - 1))
    return Object.fromEntries(
      Array.from({ length: Math.floor(random() * 5) }, () => [
        pick(['a', 'b', 'c', 'd', 'x', 'é']),
        value(depth - 1),
      ]),
    )
  }
  const schemas = SCHEMAS.filter((s) => Object.keys(s).length)
  const { emitted, roots } = checksOf(
    Object.fromEntries(schemas.map((body, i) => [`POST /${i}`, { body }])),
    duorynCheck,
  )
  const values = [
    ...plain,
    ...Array.from({ length: 500 }, () => value(3)),
    // More issues than are listed.
    { a: 'ab', c: Array.from({ length: 150 }, () => ({})) },
    Array.from({ length: 150 }, () => 'x'),
  ]
  const calls = schemas.map(
    (s) =>
      `        for t in [false, true] { let c = ${roots.get(JSON.stringify(s))}(v, "/body", 0, t) print("{\\"value\\":" + show(c.value) + ",\\"issues\\":[" + c.issues.map(i => "{\\"path\\":" + toJson(i.path) + ",\\"message\\":" + toJson(i.message) + "}").join(",") + "]}") }`,
  )
  const got = printed(
    'checks',
    `${emitted.join('\n')}\nfn main() {\n    for json in ${lists(values.map((v) => JSON.stringify(v)))} {\n        let v = readJson(json.asBytes()).getOr(Json.Null)\n${calls.join('\n')}\n    }\n}`,
  )
  const wants = values.flatMap((v) =>
    schemas.flatMap((s) => [false, true].map((texts) => validate(s, v, '/body', texts))),
  )
  expect(got.length).toBe(wants.length)
  for (const [i, line] of got.entries())
    expect(JSON.parse(line)).toEqual(JSON.parse(JSON.stringify(wants[i])))
})

test.skipIf(!COMPILER)('patterns and formats fit the same texts', () => {
  const random = randomOf(17)
  const pick = <T>(all: readonly T[]): T => all[Math.floor(random() * all.length)] as T
  const atoms = [
    ...[
      'a',
      'b',
      'Z',
      '0',
      '9',
      '_',
      '-',
      ' ',
      'é',
      '😀',
      '.',
      '\\d',
      '\\D',
      '\\w',
      '\\W',
      '\\s',
      '\\S',
    ],
    ...[
      '[a-c]',
      '[^a-c]',
      '[\\d_-]',
      '[^\\s@]',
      '[é-ü😀]',
      '[\\w.]',
      '\\.',
      '\\n',
      '\\t',
      '\\f',
      '\\v',
      '\\x41',
    ],
    ...['\\u00e9', '\\u{1F600}', '\\/', '\\$', '^', '$', '\\b', '\\B'],
  ]
  const part = (depth: number): string => {
    const kind = random()
    if (depth === 0 || kind < 0.5) return pick(atoms)
    if (kind < 0.7) return `(?:${part(depth - 1)}${pick(['', '|'])}${part(depth - 1)})`
    if (kind < 0.8) return `(${part(depth - 1)}|${part(depth - 1)})`
    const of = part(depth - 1)
    // Neither runtime repeats a place.
    return /^(\^|\$|\\b|\\B)$/.test(of)
      ? of
      : `(?:${of})${pick(['*', '+', '?', '{2}', '{1,3}', '{2,}', '*?', '+?'])}`
  }
  const sources = [
    ...Object.values(FORMATS).map((format) => format.source),
    ...['^[a-z0-9-]+$', '^\\+?[1-9]\\d{1,14}$', '^(?=a)', '(?<year>\\d{4})-\\d\\d', '^.{3,5}$', ''],
    ...Array.from({ length: 400 }, () =>
      Array.from({ length: 1 + Math.floor(random() * 4) }, () => part(2)).join(''),
    ),
  ].filter((source) => !patternIssue(source) && !hasNoCheck({ pattern: source }))
  const letters = [...'abcZ09_-. @é😀/$+:T\n\t\f\v\r\u00a0\u2028\ufeff\u0085']
  const texts = [
    ...[
      '',
      'a@b.co',
      'a@b',
      'a b@c.de',
      'ada@x.example.org',
      'https://a.example/b?c',
      'mailto:a',
      ':a',
    ],
    ...[
      '2024-02-29',
      '2023-02-29',
      '2100-02-29',
      '2000-02-29',
      '2024-13-01',
      '2024-04-31',
      '2024-1-1',
    ],
    ...[
      '2024-02-29T23:59:60Z',
      '2024-02-29T24:00:00Z',
      '2024-02-29T10:00:00.123+05:30',
      '2024-02-29T10:00:00',
    ],
    ...[
      '123e4567-e89b-12d3-a456-426614174000',
      '123e4567e89b12d3a456426614174000',
      'a-slug-9',
      '+4915112345678',
    ],
    ...Array.from({ length: 150 }, () =>
      Array.from({ length: Math.floor(random() * 7) }, () => pick(letters)).join(''),
    ),
  ]
  // In parts, as a function has a largest size.
  const parts = Array.from({ length: Math.ceil(sources.length / 50) }, (_, i) =>
    sources.slice(i * 50, i * 50 + 50),
  )
  const line = (source: string): string =>
    `    print(TEXTS.map(t => if ${fits(source, 't')} { "1" } else { "0" }).join(""))`
  const got = printed(
    'patterns',
    `private const TEXTS: List<Text> = ${lists(texts)}\n${parts.map((all, i) => `fn part${i}() uses console {\n${all.map(line).join('\n')}\n}`).join('\n')}\nfn main() uses console {\n${parts.map((_, i) => `    part${i}()\n`).join('')}}`,
  )
  expect(sources.length).toBeGreaterThan(300)
  expect(got.length).toBe(sources.length)
  for (const [i, source] of sources.entries()) {
    const own = new RegExp(source, 'u')
    const wants = texts.map((t) => (own.test(t) ? '1' : '0'))
    const wrong = texts.filter((_, at) => got[i]?.[at] !== wants[at])
    expect([source, wrong]).toEqual([source, []])
  }
})

test('a schema with a pattern that Duoryn has not has no check', () => {
  for (const pattern of ['(?=a)', '(?i:a)', '\\ud83d', '(?:a{100}){100}', `${'a'.repeat(3000)}`])
    expect([pattern, hasNoCheck({ type: 'object', properties: { a: { pattern } } })]).toEqual([
      pattern,
      true,
    ])
  for (const schema of [
    { pattern: '^a{100}$' },
    { const: { pattern: '(?=a)' } },
    { format: 'other' },
  ])
    expect(hasNoCheck(schema)).toBe(false)
  expect(hasNoCheck({ items: { 'x-fyrqo-file': {} } })).toBe(true)
})

test.skipIf(!COMPILER)('a query gives its schema the same fields', () => {
  const schemas = [
    {
      type: 'object',
      properties: { a: { type: 'array', items: { type: 'string' } }, b: { type: 'string' } },
    },
    {
      type: 'object',
      properties: { a: { type: ['array', 'string'] } },
      additionalProperties: false,
    },
    { type: 'object', additionalProperties: { type: 'array' } },
  ]
  const queries = [
    '',
    'a=1',
    'a=1&a=2&b=3&b=4',
    'c=1&c=2',
    '&&a&=x&b=%20+%zz%E0',
    'a=b=c&%61=2',
    'b=%F0%9F%98%80',
    'a+b=1&a%2Bb=2',
  ]
  const calls = schemas.map(
    (s) => `        print(show(${queryCall(s).replace('requestQuery()', 'query')}))`,
  )
  const got = printed(
    'queries',
    `fn main() {\n    for query in ${lists(queries)} {\n${calls.join('\n')}\n    }\n}`,
  )
  expect(got.map((line) => JSON.parse(line))).toEqual(
    queries.flatMap((q) => schemas.map((s) => queryValues(s, new URLSearchParams(q)))),
  )
})
