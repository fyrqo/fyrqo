import { describe, expect, test } from 'bun:test'
import { diffDocuments, formatChanges } from '#openapi/diff'
import { SchemaDiff } from '#openapi/diff-schemas'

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

const ref = (name: string): Json => ({ $ref: `#/components/schemas/${name}` })
/** The discriminator `pet`, its values by the schema each means. */
const mapped = (names: Record<string, string>): Json => ({
  propertyName: 'pet',
  mapping: Object.fromEntries(Object.entries(names).map(([k, v]) => [k, ref(v).$ref])),
})

/** Webhooks by name, each with the schema of what it sends. */
const hooks = (events: Record<string, Json>): Json => ({
  ...doc({}),
  webhooks: Object.fromEntries(
    Object.entries(events).map(([name, schema]) => [
      name,
      {
        post: {
          requestBody: { required: true, content: { [J]: { schema } } },
          responses: { 200: ok },
        },
      },
    ]),
  ),
})
/** `POST /x`, which calls the client back with `schema`. */
const callback = (schema: Json): Json => {
  const post = { requestBody: { content: { [J]: { schema } } }, responses: { 200: ok } }
  return doc({
    '/x': {
      post: { callbacks: { done: { '{$request.body#/url}': { post } } }, responses: { 200: ok } },
    },
  })
}

/** `GET /x` with a query parameter, which calls the client back as the client called it. */
const relay = (parameter: Json): Json =>
  doc({
    '/x': {
      get: {
        parameters: [parameter],
        callbacks: { next: { '{$url}': { $ref: '#/paths/~1x' } } },
        responses: { 200: ok },
      },
    },
  })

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
    'two paths that differ in the name of a parameter only, each with its own method',
    doc({
      '/x/{id}': { get: { responses: { 200: ok } } },
      '/x/{key}': { delete: { responses: { 200: ok } } },
    }),
    doc({
      '/x/{id}': { get: { responses: { 200: ok } } },
      '/x/{name}': { delete: { deprecated: true, responses: { 200: ok } } },
    }),
    [[false, 'DELETE /x/{name}', 'deprecated']],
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
  [
    'the type of a response header changed, its name written in small letters',
    doc({
      '/x': { get: { responses: { 200: { ...ok, headers: { 'X-Left': { schema: int } } } } } },
    }),
    doc({
      '/x': { get: { responses: { 200: { ...ok, headers: { 'x-left': { schema: str } } } } } },
    }),
    [[true, 'GET /x response 200 header x-left', 'changed the type from integer to string']],
  ],
  // How a value is written
  [
    'a list in one value instead of a parameter for each item',
    query(q('tags', { type: 'array', items: str })),
    query({ ...q('tags', { type: 'array', items: str }), explode: false }),
    [
      [
        true,
        'GET /x query tags',
        'changed the style from form, explode: true to form, explode: false',
      ],
    ],
  ],
  [
    'one value, which looks the same in each style',
    query(q('p', str)),
    query({ ...q('p', str), style: 'pipeDelimited' }),
    [],
  ],
  [
    'a parameter that becomes JSON text',
    query(q('p', obj({ a: str }))),
    query({ name: 'p', in: 'query', content: { [J]: { schema: obj({ a: str }) } } }),
    [[true, 'GET /x query p', `changed the style from form, explode: true to ${J}`]],
  ],
  [
    'a parameter of one value that becomes JSON text',
    query(q('p', str)),
    query({ name: 'p', in: 'query', content: { [J]: { schema: str } } }),
    [[true, 'GET /x query p', `changed the style from form, explode: true to ${J}`]],
  ],
  [
    'a parameter of one value that is JSON text no more',
    query({ name: 'p', in: 'query', content: { [J]: { schema: str } } }),
    query(q('p', str)),
    [[true, 'GET /x query p', `changed the style from ${J} to form, explode: true`]],
  ],
  // Webhooks and callbacks: what they send, the client receives
  [
    'a webhook that loses a field, one that gains a field, and one that is gone',
    hooks({
      paid: obj({ id: int, total: int }, ['id']),
      sent: obj({ id: int }),
      refunded: obj({ id: int }),
    }),
    hooks({ paid: obj({ id: str }, ['id']), sent: obj({ id: int, by: str }) }),
    [
      [true, `webhook POST paid request body (${J}).id`, 'changed the type from integer to string'],
      [true, `webhook POST paid request body (${J}).total`, 'removed'],
      [false, `webhook POST sent request body (${J}).by`, 'added'],
      [true, 'webhook POST refunded', 'removed'],
    ],
  ],
  [
    'a callback',
    callback(obj({ state: str }, ['state'])),
    callback(obj({}, [])),
    [
      [
        true,
        `POST /x callback done POST {$request.body#/url} request body (${J}).state`,
        'removed',
      ],
    ],
  ],
  [
    'a callback that leads back to its own operation',
    relay(q('n', str)),
    relay(q('n', int)),
    [
      [true, 'GET /x query n', 'changed the type from string to integer'],
      [true, 'GET /x callback next GET {$url} query n', 'changed the type from string to integer'],
    ],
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

const num = { type: 'number' }
const nil = { type: 'null' }
const card = obj({ kind: { const: 'card' }, amount: num, number: str }, [
  'kind',
  'amount',
  'number',
])
const bank = obj({ kind: { const: 'bank' }, amount: num, iban: str }, ['kind', 'amount', 'iban'])
const cash = obj({ kind: { const: 'cash' }, amount: num }, ['kind', 'amount'])
const kind = (value: string): Json => obj({ kind: { const: value }, amount: num }, ['kind'])
const list = (...prefixItems: Json[]): Json => ({ type: 'array', prefixItems, items: false })
const map = (additionalProperties: Json | boolean): Json => ({
  type: 'object',
  additionalProperties,
})
const closed = { additionalProperties: false }

/**
 * Name, the old schema, the new one, and what is reported when it is sent and when it is received. A line that
 * starts with `!` is breaking.
 */
const SCHEMAS: [string, Json, Json, sent: string[], received: string[]][] = [
  // Unions: every value of the one side needs an alternative of the other
  [
    'an object becomes a union',
    obj({ amount: num }, ['amount']),
    { oneOf: [card, bank] },
    [
      '! (oneOf 1).kind: added, required',
      '! (oneOf 1).number: added, required',
      ': oneOf: added 1 branch(es)',
    ],
    [
      ' (oneOf 1).kind: added, required',
      ' (oneOf 1).number: added, required',
      ' (oneOf 2).kind: added, required',
      ' (oneOf 2).iban: added, required',
    ],
  ],
  [
    'a union becomes an object',
    { oneOf: [card, bank] },
    obj({ amount: num }, ['amount']),
    [
      ' (oneOf 1).kind: removed',
      ' (oneOf 1).number: removed',
      ' (oneOf 2).kind: removed',
      ' (oneOf 2).iban: removed',
    ],
    ['! (oneOf 1).kind: removed', '! (oneOf 1).number: removed', ': oneOf: removed 1 branch(es)'],
  ],
  [
    'a text becomes a union of other types',
    str,
    { anyOf: [int, { type: 'boolean' }] },
    ['!: removed the type string', ': anyOf: added 2 branch(es)'],
    ['!: anyOf: added 2 branch(es)', ': removed the type string'],
  ],
  [
    'a text becomes one of several types',
    str,
    { anyOf: [int, str] },
    [': anyOf: added 1 branch(es)'],
    ['!: anyOf: added 1 branch(es)'],
  ],
  ['a union in another order', { oneOf: [card, bank] }, { oneOf: [bank, card] }, [], []],
  [
    'a new branch before the others',
    { oneOf: [card, bank] },
    { oneOf: [cash, card, bank] },
    [': oneOf: added 1 branch(es)'],
    ['!: oneOf: added 1 branch(es)'],
  ],
  [
    'a branch replaced by another kind',
    { oneOf: [card, bank] },
    { oneOf: [card, cash] },
    ['!: oneOf: removed 1 branch(es)', ': oneOf: added 1 branch(es)'],
    ['!: oneOf: added 1 branch(es)', ': oneOf: removed 1 branch(es)'],
  ],
  [
    'a branch asks for one more field',
    { oneOf: [card, cash] },
    {
      oneOf: [
        obj({ kind: { const: 'cash' }, amount: num, till: int }, ['kind', 'amount', 'till']),
        card,
      ],
    },
    ['! (oneOf 1).till: added, required'],
    [' (oneOf 1).till: added, required'],
  ],
  [
    'one object for two kinds becomes a union by kind: not shown to fit when sent',
    obj({ kind: { enum: ['card', 'bank'] }, amount: num }, ['kind']),
    { oneOf: [kind('card'), kind('bank')] },
    ['! (oneOf 1).kind: removed the value "bank"', ': oneOf: added 1 branch(es)'],
    [' (oneOf 1).kind: removed the value "bank"', ' (oneOf 2).kind: removed the value "card"'],
  ],
  [
    'a branch that takes the values of another one too',
    { oneOf: [obj({ a: str }, ['a'])] },
    { oneOf: [obj({ a: str }, ['a']), obj({ a: str, b: str }, ['a'])] },
    ['! (oneOf 1): can match another branch of oneOf as well', ': oneOf: added 1 branch(es)'],
    [' (oneOf 2).b: added'],
  ],
  [
    'a single value that another branch of oneOf takes too',
    { oneOf: [str, nil] },
    { oneOf: [str, nil, { const: 'a' }] },
    ['! (oneOf 1): can match another branch of oneOf as well'],
    [' (oneOf 3): limited to "a"'],
  ],
  [
    'a new branch of oneOf that no old value can match',
    { oneOf: [obj({ a: str }, ['a'], closed), str] },
    { oneOf: [obj({ a: str }, ['a'], closed), str, obj({ b: str }, ['b'])] },
    [': oneOf: added 1 branch(es)'],
    ['!: oneOf: added 1 branch(es)'],
  ],
  [
    'anyOf becomes oneOf, no value fits two',
    { anyOf: [card, bank] },
    { oneOf: [card, bank] },
    [],
    [],
  ],
  [
    'two old branches that meet the same new one: each line once',
    { anyOf: [obj({ a: str }, ['a']), obj({ b: str }, ['b'])] },
    { anyOf: [obj({ c: str }, ['c']), int] },
    [
      ' (anyOf 1).a: removed',
      '! (anyOf 1).c: added, required',
      ' (anyOf 1).b: removed',
      ': anyOf: added 1 branch(es)',
    ],
    [
      '! (anyOf 1).a: removed',
      ' (anyOf 1).c: added, required',
      '!: anyOf: added 1 branch(es)',
      ': anyOf: removed 1 branch(es)',
    ],
  ],
  [
    'a union beside a field: the branch that changed is found by its fields',
    { ...obj({ id: str }), anyOf: [obj({ a: str }, ['a']), obj({ b: str }, ['b'])] },
    { ...obj({ id: str }), anyOf: [obj({ b: str, c: int }, ['b']), obj({ a: str }, ['a'])] },
    [' (anyOf 1).c: added'],
    [' (anyOf 1).c: added'],
  ],
  // Single values, written in several ways
  [
    'null, written in three ways',
    obj({ a: { type: ['string', 'null'] }, b: { type: 'string', nullable: true } }),
    obj({ a: { anyOf: [str, nil] }, b: { anyOf: [nil, str] } }),
    [],
    [],
  ],
  [
    'null added to a union',
    { anyOf: [str, int] },
    { anyOf: [str, int, nil] },
    [': added the value null'],
    ['!: added the value null'],
  ],
  [
    'a list of values becomes a union of them, and gets one more',
    { enum: ['a', 'b'] },
    { anyOf: [{ const: 'b' }, { const: 'a' }, { const: 'c' }] },
    [': added the value "c"'],
    ['!: added the value "c"'],
  ],
  [
    'a text that may be null is limited to values',
    { anyOf: [str, nil] },
    { enum: ['a', 'b', null] },
    ['! (anyOf 1): limited to "a", "b"'],
    [' (anyOf 1): limited to "a", "b"'],
  ],
  [
    'a list of values becomes a text, but a shorter one',
    { enum: ['a', 'abc'] },
    { type: 'string', maxLength: 2 },
    ['!: removed the value "abc"', ': no longer limited to a list of values'],
    ['!: no longer limited to a list of values'],
  ],
  // Discriminators
  [
    'the name of a branch changed in the discriminator',
    { oneOf: [ref('Cat'), ref('Dog')], discriminator: mapped({ cat: 'Cat', dog: 'Dog' }) },
    { oneOf: [ref('Cat'), ref('Dog')], discriminator: mapped({ kitty: 'Cat', dog: 'Dog' }) },
    ['! (oneOf 1).pet: removed the value "cat"', ' (oneOf 1).pet: added the value "kitty"'],
    ['! (oneOf 1).pet: added the value "kitty"', ' (oneOf 1).pet: removed the value "cat"'],
  ],
  [
    'a discriminator beside branches that say it already',
    { oneOf: [ref('Card'), ref('Bank')] },
    { oneOf: [ref('Card'), ref('Bank')], discriminator: { propertyName: 'kind' } },
    [],
    [],
  ],
  [
    'another field as the discriminator of an object',
    { ...obj({ pet: str, by: str }), discriminator: { propertyName: 'pet' } },
    { ...obj({ pet: str, by: str }), discriminator: { propertyName: 'by' } },
    ['!: changed the rule discriminator'],
    ['!: changed the rule discriminator'],
  ],
  // Objects: other fields, names, patterns
  [
    'an object that takes no other fields gets one',
    obj({ a: str }, [], closed),
    obj({ a: str, b: str }, [], closed),
    ['.b: added'],
    ['!.b: added, and no other field was allowed'],
  ],
  [
    'an object takes other fields',
    obj({ a: str }, [], closed),
    obj({ a: str }),
    [': takes other fields'],
    ['!: takes other fields'],
  ],
  [
    'an object closed by unevaluatedProperties gets a field',
    { allOf: [ref('Cat')], ...obj({ a: str }), unevaluatedProperties: false },
    { allOf: [ref('Cat')], ...obj({ a: str, b: str }), unevaluatedProperties: false },
    ['.b: added'],
    ['!.b: added, and no other field was allowed'],
  ],
  [
    'an object is no longer open for the fields that a rule beside it is about',
    {
      ...obj({ a: str }, ['a'], { additionalProperties: true }),
      unevaluatedProperties: { enum: ['x'] },
    },
    { ...obj({ a: str }, ['a']), unevaluatedProperties: { enum: ['x'] } },
    ['![*]: narrowed the type from any to string'],
    ['[*]: narrowed the type from any to string', '[*]: limited to "x"'],
  ],
  [
    'the values of a map get a type',
    { type: 'object' },
    map(int),
    ['![*]: narrowed the type from any to integer'],
    ['[*]: narrowed the type from any to integer'],
  ],
  [
    'a map gets a field of another type',
    map(str),
    { ...map(str), properties: { a: int } },
    ['.a: added', '!.a: changed the type from string to integer'],
    ['.a: added', '!.a: changed the type from string to integer'],
  ],
  [
    'fields by a pattern',
    { ...map(str), patternProperties: { '^x-': str } },
    { ...map(str), patternProperties: { '^x-': int } },
    ['![/^x-/]: changed the type from string to integer'],
    ['![/^x-/]: changed the type from string to integer'],
  ],
  [
    'a field that a pattern was about gets a type of its own',
    { ...obj({ a: str }, [], closed), patternProperties: { '^x-': str } },
    { ...obj({ a: str, 'x-b': int }, [], closed), patternProperties: { '^x-': str } },
    ['.x-b: added', '!.x-b: narrowed the type from any to integer'],
    ['!.x-b: added, and no other field was allowed'],
  ],
  [
    'the names of fields',
    map(str),
    { ...map(str), propertyNames: { maxLength: 3 } },
    ['!: added the rule propertyNames'],
    [': added the rule propertyNames'],
  ],
  // Lists
  [
    'a tuple gets one more item',
    list(num, num),
    list(num, num, num),
    ['[2]: widened the type from nothing to number'],
    ['![2]: widened the type from nothing to number'],
  ],
  [
    'an item of a tuple gets another type',
    list(num, num),
    list(num, str),
    ['![1]: changed the type from number to string'],
    ['![1]: changed the type from number to string'],
  ],
  [
    'items must differ',
    { type: 'array', items: str },
    { type: 'array', items: str, uniqueItems: true },
    ['!: added the rule uniqueItems'],
    [': added the rule uniqueItems'],
  ],
  // Other rules
  [
    'another step',
    { type: 'integer', multipleOf: 4 },
    { type: 'integer', multipleOf: 6 },
    ['!: changed the multipleOf from 4 to 6'],
    ['!: changed the multipleOf from 4 to 6'],
  ],
  [
    'a value refused by not',
    str,
    { ...str, not: { const: 'admin' } },
    ['!: added the rule not'],
    [': added the rule not'],
  ],
  [
    'a rule by if and else',
    obj({ a: str, b: str }),
    obj({ a: str, b: str }, [], { if: { required: ['a'] }, else: { required: ['b'] } }),
    ['!: added the rule if'],
    [': added the rule if'],
  ],
  [
    'a rule that can allow a field of a closed object',
    { ...obj({ a: str }), unevaluatedProperties: false },
    {
      ...obj({ a: str }),
      dependentSchemas: { a: { properties: { b: str } } },
      unevaluatedProperties: false,
    },
    [
      '!: added the rule dependentSchemas',
      '!: added the rule unevaluatedProperties',
      ': takes other fields',
    ],
    [
      ': added the rule dependentSchemas',
      ': added the rule unevaluatedProperties',
      '!: takes other fields',
    ],
  ],
  [
    'a rule beside a $ref',
    ref('Cat'),
    { ...ref('Cat'), required: ['claws'] },
    ['!.claws: made required'],
    ['.claws: made required'],
  ],
  [
    'two closed objects in allOf: no field fits both',
    { allOf: [ref('Cat'), obj({ by: str })] },
    { allOf: [ref('Cat'), obj({ by: str }, [], closed)] },
    ['!: added the rule allOf', '.by: removed'],
    [': added the rule allOf', '!.by: removed'],
  ],
  [
    'only notes and the order of keys changed',
    { ...obj({ a: { ...str, title: 'A' }, b: { ...int, default: 1 } }, ['a', 'b']), title: 'Old' },
    {
      description: 'New',
      required: ['b', 'a'],
      properties: { b: { ...int, default: 2 }, a: { description: 'The first', ...str } },
      type: 'object',
    },
    [],
    [],
  ],
]

describe('fyrqo api diff', () => {
  for (const [name, before, after, expected] of TABLE)
    test(name, () => {
      const changes = diffDocuments(before, after).map((c) => [c.breaking, c.at, c.change])
      expect(changes).toEqual(expected)
    })

  describe('schemas, sent and received', () => {
    const schemas = {
      Card: card,
      Bank: bank,
      Cat: obj({ pet: str, claws: int }),
      Dog: obj({ pet: str, bark: int }),
    }
    const paths = (schema: Json, dir: string): Json => ({
      '/x': {
        post: {
          ...(dir === 'sent' && {
            requestBody: { required: true, content: { [J]: { schema } } },
          }),
          responses: { 200: { ...ok, ...(dir !== 'sent' && { content: { [J]: { schema } } }) } },
        },
      },
    })
    for (const [name, before, after, sent, received] of SCHEMAS)
      test(name, () => {
        for (const [dir, expected] of Object.entries({ sent, received })) {
          const at = `POST /x ${dir === 'sent' ? 'request body' : 'response 200'} (${J})`
          const lines = diffDocuments(
            doc(paths(before, dir), schemas),
            doc(paths(after, dir), schemas),
          ).map((c) => `${c.breaking ? '!' : ''}${c.at.replace(at, '')}: ${c.change}`)
          expect({ [dir]: lines }).toEqual({ [dir]: expected })
        }
      })
  })

  test('schemas that name each other: every document ends, each schema at its nearest place', () => {
    // Each of the 40 names the next one twice: there are 2^39 ways to the last one.
    const layers = (last: Json): Json =>
      Object.fromEntries(
        Array.from({ length: 40 }, (_, i) => [
          `L${i}`,
          i === 39 ? last : obj({ a: ref(`L${i + 1}`), b: ref(`L${i + 1}`) }),
        ]),
      )
    const before = answer(ref('L0'), layers(str))
    expect(diffDocuments(before, answer(ref('L0'), layers(str)))).toEqual([])
    expect(diffDocuments(before, answer(ref('L0'), layers(int)))).toEqual([
      {
        breaking: true,
        at: `${RES}${'.a'.repeat(39)}`,
        change: 'changed the type from string to integer',
      },
    ])
    // Each of the 12 names all 12.
    const names = Array.from({ length: 12 }, (_, i) => `M${i}`)
    const mesh = (id: Json): Json =>
      Object.fromEntries(
        names.map((name) => [
          name,
          obj({ id, ...Object.fromEntries(names.map((n) => [n, ref(n)])) }),
        ]),
      )
    const changes = diffDocuments(answer(ref('M0'), mesh(str)), answer(ref('M0'), mesh(int)))
    expect(changes.map((c) => c.at).sort()).toEqual(
      names.map((name) => `${RES}${name === 'M0' ? '' : `.${name}`}.id`).sort(),
    )
  })

  test('a union with too many alternatives to work out is compared as one rule', () => {
    const pets = (Dog: Json): Json => {
      const either = (i: number): Json => ({ anyOf: [obj({ [`a${i}`]: str }), ref('Dog')] })
      return answer({ allOf: Array.from({ length: 12 }, (_, i) => either(i)) }, { Dog })
    }
    expect(diffDocuments(pets(obj({ bark: int })), pets(obj({ bark: int })))).toEqual([])
    const changes = diffDocuments(pets(obj({ bark: int })), pets(obj({ bark: str })))
    expect(changes.some((c) => c.breaking)).toBe(true)
  })

  test('the work has a limit: what is left counts as breaking, with its place', () => {
    const page = (id: Json): Json => obj({ first: ref('A'), rest: { type: 'array', items: id } })
    const compare = (limit: number): string[] => {
      const lines: string[] = []
      const [before, after] = [str, int].map((id) => doc({}, { A: obj({ id }) }))
      const diff = new SchemaDiff(
        before ?? {},
        after ?? {},
        (breaking, at, change) => lines.push(`${breaking ? '!' : ''}${at}: ${change}`),
        limit,
      )
      diff.compare(page(str), page(int), 'request', 'body')
      return lines
    }
    const changed = 'changed the type from string to integer'
    expect(compare(100)).toEqual([`!body.rest[]: ${changed}`, `!body.first.id: ${changed}`])
    expect(compare(2)).toEqual([
      '!body.rest: too large to compare',
      '!body.first: too large to compare',
    ])
  })

  test('a body reports 100 changes of each kind, then how many more', () => {
    const wide = (type: Json, more: Json = {}): Json =>
      obj({
        ...Object.fromEntries(Array.from({ length: 130 }, (_, i) => [`f${i}`, type])),
        ...more,
      })
    const added = Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`g${i}`, str]))
    const changes = diffDocuments(answer(wide(str)), answer(wide(int, added)))
    expect(changes.filter((c) => c.breaking)).toHaveLength(101)
    expect(changes.slice(-2)).toEqual([
      { breaking: true, at: RES, change: '30 more changes inside' },
      { breaking: false, at: RES, change: '1 more changes inside' },
    ])
  })

  test('a schema named by an anchor counts as changed with it', () => {
    const tree = (id: Json, title: string): Json =>
      answer(ref('Tree'), {
        Tree: {
          $dynamicAnchor: 'node',
          title,
          ...obj({ kids: { items: { $dynamicRef: '#node' } } }),
        },
        Leaf: { $dynamicAnchor: 'node', ...obj({ id }) },
      })
    expect(diffDocuments(tree(str, 'A'), tree(str, 'B'))).toEqual([])
    expect(diffDocuments(tree(str, 'A'), tree(int, 'A'))).toEqual([
      { breaking: true, at: `${RES}.kids[]`, change: 'changed the rule $dynamicRef' },
    ])
  })

  test('OpenAPI 3.0: nullable, exclusive bounds as a flag, and no words beside a $ref', () => {
    const at = (openapi: string, schema: Json): Json => ({
      ...answer(schema, { Cat: obj({ claws: int }) }),
      openapi,
    })
    const same = (before: Json, after: Json): void =>
      expect(diffDocuments(at('3.0.3', before), at('3.1.0', after))).toEqual([])
    same({ type: 'string', nullable: true }, { type: ['string', 'null'] })
    same({ nullable: true, allOf: [ref('Cat')] }, { anyOf: [ref('Cat'), nil] })
    same({ type: 'string', enum: ['a'], nullable: true }, { enum: ['a', null] })
    same(
      { type: 'number', minimum: 0, exclusiveMinimum: true },
      { type: 'number', exclusiveMinimum: 0 },
    )
    const required = { ...ref('Cat'), required: ['claws'] }
    same(required, ref('Cat'))
    expect(diffDocuments(at('3.0.3', required), at('3.1.0', required))).toEqual([
      { breaking: false, at: `${RES}.claws`, change: 'made required' },
    ])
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
