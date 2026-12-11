import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { nonPortablePatterns, patternIssue, patternsError } from '../../src/openapi/portable.ts'
import { validate } from '../../src/openapi/validate.ts'

interface Vectors {
  portable: { pattern: string; match: string[]; reject: string[] }[]
  unsupported: { pattern: string; uses: string }[]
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
  const error = patternsError({
    'GET /a': { query: { properties: { x: { pattern: '(?<=a)b' } } } },
    'channel chat': { client: { properties: { y: { pattern: '^(a)\\1$' } } } },
  })
  expect(error).toContain('GET /a /query/properties/x/pattern: "(?<=a)b" uses a lookbehind')
  expect(error).toContain('channel chat /client/properties/y/pattern')
  expect(error).toContain('portable: false')
  expect(patternsError({ 'GET /a': { query: { pattern: '^\\d+$' } } })).toBeUndefined()
})
