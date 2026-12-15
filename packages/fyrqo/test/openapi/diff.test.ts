import { describe, expect, test } from 'bun:test'
import { diffDocuments, formatChanges } from '#openapi/diff'

type Json = Record<string, unknown>
const J = 'application/json'

const doc = (paths: Json, schemas: Json = {}): Json => ({
  openapi: '3.1.0',
  info: { title: 'T', version: '1' },
  paths,
  components: { schemas },
})
const ok = { description: 'OK' }
/** `POST /x` taking `schema` as its JSON body. */
const body = (schema: Json, extra: Json = {}): Json =>
  doc({
    '/x': {
      post: {
        requestBody: { required: true, content: { [J]: { schema } }, ...extra },
        responses: { 200: ok },
      },
    },
  })
/** `GET /x` answering `schema` with 200. */
const answer = (schema: Json, schemas: Json = {}): Json =>
  doc({ '/x': { get: { responses: { 200: { ...ok, content: { [J]: { schema } } } } } } }, schemas)
/** `GET /x` with these query parameters. */
const query = (...parameters: Json[]): Json =>
  doc({ '/x': { get: { parameters, responses: { 200: ok } } } })
const q = (name: string, schema: Json, required = false): Json => ({
  name,
  in: 'query',
  required,
  schema,
})
const obj = (properties: Json, required: string[] = [], extra: Json = {}): Json => ({
  type: 'object',
  properties,
  required,
  ...extra,
})
const str = { type: 'string' }
const int = { type: 'integer' }

const REQ = `POST /x request body (${J})`
const RES = `GET /x response 200 (${J})`

/** Name, the old document, the new one, and every change as `[breaking, at, change]`. */
const TABLE: [string, Json, Json, [boolean, string, string][]][] = [
  // Operations
  ['an operation removed', query(), doc({}), [[true, 'GET /x', 'removed']]],
  ['an operation added', doc({}), query(), [[false, 'GET /x', 'added']]],
  [
    'a path parameter renamed: the same endpoint',
    doc({
      '/x/{id}': {
        get: {
          parameters: [{ name: 'id', in: 'path', required: true, schema: str }],
          responses: { 200: ok },
        },
      },
    }),
    doc({
      '/x/{key}': {
        get: {
          parameters: [{ name: 'key', in: 'path', required: true, schema: str }],
          responses: { 200: ok },
        },
      },
    }),
    [],
  ],
  [
    'an operation deprecated',
    query(),
    doc({ '/x': { get: { deprecated: true, responses: { 200: ok } } } }),
    [[false, 'GET /x', 'deprecated']],
  ],
  // Parameters: sent by the client
  [
    'a required parameter added',
    query(),
    query(q('p', str, true)),
    [[true, 'GET /x query p', 'added']],
  ],
  [
    'an optional parameter added',
    query(),
    query(q('p', str)),
    [[false, 'GET /x query p', 'added']],
  ],
  [
    'a parameter removed',
    query(q('p', str, true)),
    query(),
    [[false, 'GET /x query p', 'removed']],
  ],
  [
    'a parameter made required',
    query(q('p', str)),
    query(q('p', str, true)),
    [[true, 'GET /x query p', 'made required']],
  ],
  [
    'a parameter made optional',
    query(q('p', str, true)),
    query(q('p', str)),
    [[false, 'GET /x query p', 'made optional']],
  ],
  [
    'a parameter type narrowed',
    query(q('p', { type: ['string', 'integer'] })),
    query(q('p', int)),
    [[true, 'GET /x query p', 'narrowed the type from string | integer to integer']],
  ],
  [
    'a parameter type widened',
    query(q('p', int)),
    query(q('p', { type: 'number' })),
    [[false, 'GET /x query p', 'widened the type from integer to number']],
  ],
  [
    'a request enum value removed',
    query(q('p', { type: 'string', enum: ['a', 'b'] })),
    query(q('p', { type: 'string', enum: ['a'] })),
    [[true, 'GET /x query p', 'removed the value "b"']],
  ],
  [
    'a request enum value added',
    query(q('p', { type: 'string', enum: ['a'] })),
    query(q('p', { type: 'string', enum: ['a', 'b'] })),
    [[false, 'GET /x query p', 'added the value "b"']],
  ],
  // Request bodies
  [
    'an optional request field removed',
    body(obj({ a: str, b: str })),
    body(obj({ a: str })),
    [[false, `${REQ}.b`, 'removed']],
  ],
  [
    'a required request field removed',
    body(obj({ a: str, b: str }, ['b'])),
    body(obj({ a: str })),
    [[false, `${REQ}.b`, 'removed']],
  ],
  [
    'a request field removed from an object that takes no others',
    body(obj({ a: str, b: str })),
    body(obj({ a: str }, [], { additionalProperties: false })),
    [
      [true, `${REQ}.b`, 'removed, and no other field is taken'],
      [true, REQ, 'no longer takes other fields'],
    ],
  ],
  [
    'a required request field added',
    body(obj({})),
    body(obj({ a: str }, ['a'])),
    [[true, `${REQ}.a`, 'added, required']],
  ],
  [
    'an optional request field added',
    body(obj({})),
    body(obj({ a: str })),
    [[false, `${REQ}.a`, 'added']],
  ],
  [
    'a request field made required',
    body(obj({ a: str })),
    body(obj({ a: str }, ['a'])),
    [[true, `${REQ}.a`, 'made required']],
  ],
  [
    'a request field made optional',
    body(obj({ a: str }, ['a'])),
    body(obj({ a: str })),
    [[false, `${REQ}.a`, 'made optional']],
  ],
  [
    'a request maximum lowered',
    body(obj({ a: { type: 'string', maxLength: 10 } })),
    body(obj({ a: { type: 'string', maxLength: 5 } })),
    [[true, `${REQ}.a`, 'maxLength 10 → 5']],
  ],
  [
    'a request minimum lowered',
    body(obj({ a: { type: 'integer', minimum: 5 } })),
    body(obj({ a: { type: 'integer', minimum: 1 } })),
    [[false, `${REQ}.a`, 'minimum 5 → 1']],
  ],
  [
    'a pattern changed',
    body(obj({ a: { type: 'string', pattern: '^a' } })),
    body(obj({ a: { type: 'string', pattern: '^b' } })),
    [[true, `${REQ}.a`, 'changed the pattern from ^a to ^b']],
  ],
  [
    'a request body added, required',
    doc({ '/x': { post: { responses: { 200: ok } } } }),
    body(str),
    [[true, 'POST /x request body', 'added, required']],
  ],
  [
    'a request body removed',
    body(str),
    doc({ '/x': { post: { responses: { 200: ok } } } }),
    [[false, 'POST /x request body', 'removed (the server ignores it)']],
  ],
  [
    'a request body made required',
    body(str, { required: false }),
    body(str),
    [[true, 'POST /x request body', 'made required']],
  ],
  [
    'a request media type removed',
    body(str),
    doc({
      '/x': {
        post: {
          requestBody: { required: true, content: { 'text/plain': { schema: str } } },
          responses: { 200: ok },
        },
      },
    }),
    [
      [true, REQ, 'removed'],
      [false, 'POST /x request body (text/plain)', 'added'],
    ],
  ],
  [
    'a request union gained a branch',
    body({ oneOf: [str] }),
    body({ oneOf: [str, int] }),
    [[false, REQ, 'oneOf: added 1 branch(es)']],
  ],
  // Responses: received by the client
  [
    'a response field removed',
    answer(obj({ a: str, b: str })),
    answer(obj({ a: str })),
    [[true, `${RES}.b`, 'removed']],
  ],
  [
    'a response field added',
    answer(obj({ a: str })),
    answer(obj({ a: str, b: str }, ['b'])),
    [[false, `${RES}.b`, 'added, required']],
  ],
  [
    'a response field made optional',
    answer(obj({ a: str }, ['a'])),
    answer(obj({ a: str })),
    [[true, `${RES}.a`, 'made optional']],
  ],
  [
    'a response field made required',
    answer(obj({ a: str })),
    answer(obj({ a: str }, ['a'])),
    [[false, `${RES}.a`, 'made required']],
  ],
  [
    'a response type widened (3.1 null)',
    answer(obj({ a: str })),
    answer(obj({ a: { type: ['string', 'null'] } })),
    [[true, `${RES}.a`, 'widened the type from string to string | null']],
  ],
  [
    'a response type widened (3.0 nullable)',
    answer(obj({ a: str })),
    answer(obj({ a: { type: 'string', nullable: true } })),
    [[true, `${RES}.a`, 'widened the type from string to string | null']],
  ],
  [
    'a response type narrowed',
    answer(obj({ a: { type: ['string', 'null'] } })),
    answer(obj({ a: str })),
    [[false, `${RES}.a`, 'narrowed the type from string | null to string']],
  ],
  [
    'a response type changed',
    answer(str),
    answer(int),
    [[true, RES, 'changed the type from string to integer']],
  ],
  [
    'a response enum value removed',
    answer({ type: 'string', enum: ['a', 'b'] }),
    answer({ type: 'string', enum: ['a'] }),
    [[false, RES, 'removed the value "b"']],
  ],
  [
    'a response enum value added',
    answer({ type: 'string', enum: ['a'] }),
    answer({ type: 'string', enum: ['a', 'b'] }),
    [[true, RES, 'added the value "b"']],
  ],
  [
    'a response union gained a branch',
    answer({ anyOf: [str] }),
    answer({ anyOf: [str, int] }),
    [[true, RES, 'anyOf: added 1 branch(es)']],
  ],
  [
    'a field of an array item removed',
    answer({ type: 'array', items: obj({ a: str, b: str }) }),
    answer({ type: 'array', items: obj({ a: str }) }),
    [[true, `${RES}[].b`, 'removed']],
  ],
  [
    'a status changed',
    query(),
    doc({ '/x': { get: { responses: { 201: ok } } } }),
    [
      [true, 'GET /x response 200', 'removed'],
      [false, 'GET /x response 201', 'added'],
    ],
  ],
  [
    'an error status removed',
    doc({ '/x': { get: { responses: { 200: ok, 404: ok } } } }),
    query(),
    [[true, 'GET /x response 404', 'removed']],
  ],
  [
    'a response body removed',
    answer(str),
    query(),
    [[true, 'GET /x response 200', 'removed the body']],
  ],
  [
    'a response header removed',
    doc({ '/x': { get: { responses: { 200: { ...ok, headers: { ETag: { schema: str } } } } } } }),
    query(),
    [[true, 'GET /x response 200 header ETag', 'removed']],
  ],
  // `$ref`, `allOf` and cycles
  [
    'a change in a referenced schema shows where it is used, through allOf and a cycle',
    answer(
      { $ref: '#/components/schemas/Node' },
      {
        Node: {
          allOf: [
            { $ref: '#/components/schemas/Base' },
            obj({ children: { type: 'array', items: { $ref: '#/components/schemas/Node' } } }),
          ],
        },
        Base: obj({ id: str, name: str }, ['id']),
      },
    ),
    answer(
      { $ref: '#/components/schemas/Node' },
      {
        Node: {
          allOf: [
            { $ref: '#/components/schemas/Base' },
            obj({ children: { type: 'array', items: { $ref: '#/components/schemas/Node' } } }),
          ],
        },
        Base: obj({ id: str }, ['id']),
      },
    ),
    [[true, `${RES}.name`, 'removed']],
  ],
  ['the same document', body(obj({ a: str })), body(obj({ a: str })), []],
]

describe('fyrqo api diff', () => {
  for (const [name, before, after, expected] of TABLE)
    test(name, () => {
      const changes = diffDocuments(before, after).map((c) => [c.breaking, c.at, c.change])
      expect(changes).toEqual(expected)
    })

  test('the text: one line per change, then the counts', () => {
    const changes = diffDocuments(answer(obj({ a: str, b: str })), answer(obj({ a: str, c: str })))
    expect(formatChanges(changes)).toBe(
      [
        `breaking      ${RES}.b: removed`,
        `non-breaking  ${RES}.c: added`,
        '1 breaking, 1 non-breaking',
      ].join('\n'),
    )
    expect(formatChanges([])).toBe('No changes.')
  })
})
