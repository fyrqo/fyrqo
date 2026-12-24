import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { SCHEMA_FORMAT_DATE, SCHEMA_FORMAT_DATE_TIME, SCHEMA_FORMAT_URI } from '#config/defaults'
import { nonPortablePatterns, patternIssue, portableError } from '../../src/openapi/portable.ts'
import { validate } from '../../src/openapi/validate.ts'

interface Vectors {
  portable: { pattern: string; match: string[]; reject: string[] }[]
  unsupported: { pattern: string; uses: string }[]
  formats: { format: string; match: string[]; reject: string[] }[]
}
const vectors = JSON.parse(
  readFileSync(
    join(import.meta.dir, '../../../../crates/fyrqo/tests/fixtures/patterns.json'),
    'utf8',
  ),
) as Vectors

test('portable patterns: accepted at build time, the same verdicts as the Rust validator', () => {
  for (const v of vectors.portable) {
    expect(patternIssue(v.pattern)).toBeUndefined()
    const schema = { type: 'string', pattern: v.pattern }
    for (const s of v.match) expect(validate(schema, s).issues).toEqual([])
    for (const s of v.reject) expect(validate(schema, s).issues).toHaveLength(1)
  }
})

test('patterns Rust cannot compile are named at build time; TS still validates them', () => {
  for (const v of vectors.unsupported) expect(patternIssue(v.pattern)).toContain(v.uses)
  // JavaScript rejects it too: the issue says so.
  expect(patternIssue('a{,3}')).toContain('JavaScript')
  expect(patternIssue('(?i)a')).toContain('JavaScript')
  // The TS validator keeps working with a lookahead (a TS-only app, `portable: false`).
  const sku = { type: 'string', pattern: '^(?=.*\\d)[A-Z0-9]{6}$' }
  expect(validate(sku, 'AB12CD').issues).toEqual([])
  expect(validate(sku, 'ABCDEF').issues).toHaveLength(1)
})

test('the build diagnostic names the operation and the schema path', () => {
  const found = nonPortablePatterns({
    'POST /api/items': {
      body: {
        type: 'object',
        properties: {
          sku: { type: 'string', pattern: '^(?=.*\\d)[A-Z0-9]{6}$' },
          // A property called `pattern` is not the keyword.
          pattern: { type: 'string', default: '(?=x)' },
          tags: { type: 'array', items: { type: 'string', pattern: '^\\p{L}+$' } },
        },
      },
    },
    'SEARCH /search': { query: { type: 'object', properties: { q: { pattern: '^\\w+$' } } } },
  })
  expect(found.map((f) => `${f.at} ${f.issue}`)).toEqual([
    `POST /api/items /body/properties/sku/pattern ${patternIssue('^(?=.*\\d)[A-Z0-9]{6}$')}`,
    `POST /api/items /body/properties/tags/items/pattern ${patternIssue('^\\p{L}+$')}`,
  ])
})

test('the build error lists every pattern, and none for portable schemas', () => {
  const error = portableError({
    'GET /a': { query: { properties: { x: { pattern: '(?<=a)b' } } } },
    'channel chat': { client: { properties: { y: { pattern: '^(a)\\1$' } } } },
  })
  expect(error).toContain('GET /a /query/properties/x/pattern: "(?<=a)b" uses a lookbehind')
  expect(error).toContain('channel chat /client/properties/y/pattern')
  expect(error).toContain('portable: false')
  expect(portableError({ 'GET /a': { query: { pattern: '^\\d+$' } } })).toBeUndefined()
})

test('formats: the same verdicts as the Rust validator', () => {
  for (const v of vectors.formats) {
    const schema = { type: 'string', format: v.format }
    for (const s of v.match) expect(validate(schema, s).issues, `${v.format} ${s}`).toEqual([])
    for (const s of v.reject) expect(validate(schema, s).issues, `${v.format} ${s}`).toHaveLength(1)
  }
})

test('the day of a `date-time` is what a `date` is', () => {
  expect(SCHEMA_FORMAT_DATE_TIME).toStartWith(`${SCHEMA_FORMAT_DATE.slice(0, -1)}T`)
})

test("the shared rules' whitespace is JavaScript's `\\s`, for every character", () => {
  const uri = new RegExp(SCHEMA_FORMAT_URI)
  const differ: string[] = []
  for (let c = 0; c <= 0x10ffff; c++) {
    if (c >= 0xd800 && c <= 0xdfff) continue
    const s = `a:${String.fromCodePoint(c)}`
    if (uri.test(s) !== /^a:\S$/u.test(s)) differ.push(c.toString(16))
  }
  expect(differ).toEqual([])
})
