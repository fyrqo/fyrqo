import { describe, expect, test } from 'bun:test'
import { renderApiDocs, renderApiDocsSet } from '../../src/api-docs/index.ts'
import { rules, sample } from '../../src/api-docs/schema.ts'
import { PAGE_SCRIPT } from '../../src/api-docs/script.ts'
import { scan } from '../../src/openapi/validate.ts'

const doc = {
  openapi: '3.2.1',
  info: { title: 'Shop <API>', version: '2' },
  servers: [{ url: 'https://api.example.com' }],
  paths: {
    '/api/users/{id}': {
      get: {
        tags: ['users'],
        summary: 'Get a user',
        operationId: 'getUser',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        security: [{ bearer: [] }],
        'x-rate-limit': { limit: 5, window: 60, key: 'ip' },
        responses: {
          200: {
            description: 'OK',
            headers: { 'Cache-Control': { schema: { type: 'string', example: 'max-age=60' } } },
            content: { 'application/json': { schema: { $ref: '#/components/schemas/User' } } },
          },
        },
      },
    },
    '/api/users': {
      post: {
        operationId: 'createUser',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/User' } } },
        },
        responses: { 201: { description: 'Created' } },
      },
    },
  },
  webhooks: {
    'user.created': {
      post: {
        operationId: 'userCreated',
        requestBody: {
          content: { 'application/json': { schema: { $ref: '#/components/schemas/User' } } },
        },
        responses: { '2XX': { description: 'Received.' } },
      },
    },
  },
  components: {
    schemas: {
      User: {
        type: 'object',
        properties: {
          email: { type: 'string', format: 'email' },
          age: { type: 'integer', minimum: 0 },
        },
        required: ['email'],
      },
    },
    securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } },
  },
}

test('renders operations, schemas, samples and the try-it panel', () => {
  const html = renderApiDocs(doc, { codeSamples: ['curl', 'client'] })
  expect(html).toContain('<title>Shop &lt;API&gt;</title>')
  expect(html).toContain('id="getUser" data-search=')
  expect(html).toContain(
    '<span class="fq-m fq-m-get">GET</span> <code class="fq-path">/api/users/{id}</code>',
  )
  expect(html).toContain('<strong>bearer</strong>: bearer token')
  expect(html).toContain(
    '<code class="fq-name">email</code> <span class="fq-type">string <small>(email)</small></span> <span class="fq-req">required</span>',
  )
  expect(html).toContain('≥ 0')
  // Samples are escaped as all page text is (`'` too), and read the same; the base URL is the switcher's.
  expect(html).toContain(
    'curl -X POST &#39;<span class="fq-base">https://api.example.com</span>/api/users&#39;',
  )
  expect(html).toContain('-H &quot;Authorization: Bearer $BEARER&quot;')
  expect(html).toContain('&quot;email&quot;: &quot;user@example.com&quot;')
  expect(html).toContain(
    'api.get(&#39;/api/users/{id}&#39;, {\n  params: { &quot;id&quot;: &quot;123e4567-e89b-12d3-a456-426614174000&quot; },\n})',
  )
  expect(html).not.toContain('<summary>fetch</summary>')
  expect(html).toContain('data-method="POST" data-path="/api/users"')
  expect(renderApiDocs(doc, { tryIt: false })).not.toContain('class="fq-try"')
  expect(renderApiDocs(doc, { tryIt: false })).not.toContain('<dialog')
})

describe('an example made from a schema', () => {
  const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` })
  const object = (properties: Record<string, unknown>, required = Object.keys(properties)) => ({
    type: 'object',
    properties,
    required,
  })
  const text = { type: 'string' }
  const layer = (i: number) =>
    i < 30 ? object({ a: ref(`L${i + 1}`), b: ref(`L${i + 1}`) }) : text
  const schemas: Record<string, unknown> = {
    User: object({ id: text, email: { type: 'string', format: 'email' } }),
    Admin: { allOf: [ref('User'), object({ rights: { type: 'array', items: text } })] },
    Page: object({ items: { type: 'array', items: ref('User') }, total: { type: 'integer' } }),
    Team: object({ lead: ref('Admin'), page: ref('Page') }),
    Node: object(
      {
        name: text,
        children: { type: 'array', items: ref('Node') },
        parent: ref('Node'),
        up: { anyOf: [ref('Node'), { type: 'null' }] },
      },
      ['name', 'children', 'up'],
    ),
    ...Object.fromEntries(Array.from({ length: 31 }, (_, i) => [`L${i}`, layer(i)])),
  }
  const doc = { openapi: '3.2.0', paths: {}, components: { schemas } }

  test('goes through named schemas and fits its own', () => {
    const user = { id: 'string', email: 'user@example.com' }
    expect(sample(doc, ref('Page'))).toEqual({ items: [user], total: 0 })
    expect(sample(doc, { type: 'array', items: ref('Team') })).toEqual([
      { lead: { ...user, rights: ['string'] }, page: { items: [user], total: 0 } },
    ])
    // A schema inside itself: an empty list, no optional field, and the other branch of a union.
    expect(sample(doc, ref('Node'))).toEqual({ name: 'string', children: [], up: null })
    for (const name of ['Page', 'Admin', 'Team', 'Node']) {
      const { issues } = scan(doc, ref(name), sample(doc, ref(name)), '', false)
      expect([name, issues]).toEqual([name, []])
    }
  })

  test('ends, also where thirty layers name the next one twice', () => {
    expect(JSON.stringify(sample(doc, ref('L0'))).length).toBeLessThan(5000)
  })
})

test('rate limits, cache, security, webhooks, schemas with anchors, and permalinks', () => {
  const html = renderApiDocs(doc)
  expect(html).toContain('<dt>Rate limit</dt><dd>5 requests per 60 s per client address</dd>')
  expect(html).toContain('<code>Cache-Control: max-age=60</code>')
  expect(html).toContain(
    '<a class="fq-perma" href="#getUser" aria-label="Link to GET /api/users/{id}">#</a>',
  )
  // Named schemas link to their section, which has an anchor.
  expect(html).toContain('<a href="#schema-User">User</a>')
  expect(html).toContain('<section class="fq-schema" id="schema-User"')
  // Webhooks: their own section, named by event, with no "Try it".
  expect(html).toContain('<section class="fq-part" id="webhooks"')
  expect(html).toContain('<code class="fq-path">user.created</code>')
  const webhook = html.slice(html.indexOf('id="webhook-userCreated"'))
  expect(webhook.slice(0, webhook.indexOf('</section>'))).not.toContain('fq-try')
  // Search reaches operations, webhooks and schemas.
  expect(html.match(/data-search="/g)?.length).toBe(4)
})

test('the color scheme: the system by default with a toggle, or fixed', () => {
  const system = renderApiDocs(doc)
  expect(system).toContain('<meta name="color-scheme" content="light dark">')
  expect(system).toContain("localStorage.getItem('fq-scheme')")
  expect(system).toContain('id="fq-theme"')
  const dark = renderApiDocs(doc, {
    theme: { mode: 'dark', accent: 'tomato', css: 'p{}</style><script>' },
  })
  expect(dark).toContain('<meta name="color-scheme" content="dark">')
  expect(dark).not.toContain('id="fq-theme"')
  expect(dark).toContain(':root{--fq-accent:tomato}')
  // The theme's CSS can't close the style element.
  expect(dark).toContain('p{}<\\/style><script>')
})

test('one script, small: search, filters, switchers, credentials and "Try it"', () => {
  const html = renderApiDocs(doc)
  expect(html.match(/<script\b/gi)?.length).toBe(2)
  // The budget of the page script, as sent (gzip makes it about a third).
  expect(PAGE_SCRIPT.length).toBeLessThan(10_500)
  expect(Bun.gzipSync(PAGE_SCRIPT).length).toBeLessThan(4_000)
})

test('a set of documents: each page with the service switcher, served or exported', () => {
  const billing = { openapi: '3.1.0', info: { title: 'Billing', version: '1' }, paths: {} }
  const pages = renderApiDocsSet(
    [
      { name: '', doc },
      { name: 'billing', doc: billing, client: 'billing' },
    ],
    { path: '/docs/api', title: 'Shop' },
  )
  expect(pages.map((p) => p.path)).toEqual(['/docs/api', '/docs/api/billing'])
  expect(pages[0]?.html).toContain('<a href="/docs/api/billing">Billing</a>')
  expect(pages[0]?.html).toContain('<a href="/docs/api" aria-current="page">Shop</a>')
  expect(pages[1]?.html).toContain('<title>Billing</title>')
  // `app.trailingSlash: 'always'`: the links have the slash (no 308 first); the paths stay without it, as routes see them.
  const slashed = renderApiDocsSet(
    [
      { name: '', doc },
      { name: 'billing', doc: billing },
    ],
    { path: '/docs/api', title: 'Shop', trailingSlash: 'always' },
  )
  expect(slashed.map((p) => p.path)).toEqual(['/docs/api', '/docs/api/billing'])
  expect(slashed[0]?.html).toContain('<a href="/docs/api/billing/">Billing</a>')
  expect(slashed[1]?.html).toContain('<a href="/docs/api/">Shop</a>')
  const exported = renderApiDocsSet(
    [
      { name: '', doc },
      { name: 'billing', doc: billing },
    ],
    { path: '/docs/api' },
    'index.html',
  )
  expect(exported[0]?.html).toContain('<a href="billing/">Billing</a>')
  expect(exported[1]?.html).toContain('<a href="../index.html">Shop &lt;API&gt;</a>')
  // One document: no switcher.
  expect(renderApiDocsSet([{ name: '', doc }], { path: '/docs/api' })[0]?.html).not.toContain(
    'class="fq-svc"',
  )
})

test("another service's typed client sample names it", () => {
  const html = renderApiDocs(doc, { client: 'shop', codeSamples: ['client'] })
  expect(html).toContain('import { createClient, type Clients } from &#39;fyrqo/client&#39;')
  expect(html).toContain('createClient&lt;Clients[&#39;shop&#39;]&gt;')
})

test('counts are singular for one', () => {
  expect(rules({ minLength: 1, maxLength: 2, minItems: 1, maxItems: 3 })).toEqual([
    'at least 1 character',
    'at most 2 characters',
    'at least 1 item',
    'at most 3 items',
  ])
  expect(rules({ minProperties: 1, maxProperties: 2 })).toEqual([
    'at least 1 property',
    'at most 2 properties',
  ])
  const one = { ...doc.paths['/api/users/{id}'].get, 'x-rate-limit': { limit: 1, window: 60 } }
  expect(renderApiDocs({ paths: { '/a': { get: one } } })).toContain(
    '<dt>Rate limit</dt><dd>1 request per 60 s</dd>',
  )
})

test("the page names every media type of a body and a response: JSON and the codecs' (RFC 0031 §6)", () => {
  const schema = { type: 'array', items: { type: 'integer' } }
  const coded = {
    openapi: '3.2.1',
    info: { title: 'Lines', version: '1' },
    paths: {
      '/api/lines': {
        post: {
          operationId: 'postLines',
          requestBody: {
            required: true,
            content: { 'application/json': { schema }, 'application/x-ndjson': { schema } },
          },
          responses: {
            200: {
              description: 'OK',
              content: { 'application/json': { schema }, 'application/x-ndjson': { schema } },
            },
          },
        },
      },
    },
  }
  const html = renderApiDocs(coded)
  // One body section for the schema both types share, naming both.
  expect(html.match(/Request body <small>/g)?.length).toBe(1)
  expect(html).toContain(
    'Request body <small>application/json · application/x-ndjson · required</small>',
  )
  expect(html).toContain('OK <small>application/json · application/x-ndjson</small>')
})

test('branching model references stay bounded even with unusual names', () => {
  const ref = { $ref: '#/components/schemas/Discount%' }
  const properties = Object.fromEntries(
    Array.from({ length: 5 }, (_, i) => [`value${i}`, { type: 'array', items: ref }]),
  )
  const html = renderApiDocs({
    ...doc,
    components: { schemas: { 'Discount%': { type: 'object', properties } } },
  })
  expect(html).toContain('Discount%')
  expect(html.length).toBeLessThan(150000)
})
