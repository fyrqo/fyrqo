import { expect, test } from 'bun:test'
import { renderApiDocs } from '../../src/api-docs/index.ts'
import { prose } from '../../src/api-docs/text.ts'

/** Breaks out of text, of a double- or single-quoted attribute, and of a script. */
const X = `"'><img src=x onerror=alert(1)></script><script>alert(2)</script>`

/** A document with the payload in every string a document can hold. */
const doc = {
  openapi: X,
  info: {
    title: X,
    version: X,
    summary: X,
    description: `${X}\n\n[${X}](${X}) [a](javascript:alert(3))`,
  },
  servers: [
    { url: `https://x/${X}`, description: X },
    { url: X, description: X },
  ],
  tags: [{ name: X, description: X, parent: X }],
  'x-fyrqo-groups': [{ name: X, description: X, status: 'beta', successor: X }],
  'x-fyrqo-version': { path: `/v{version}`, header: X, default: X },
  security: [{ [X]: [X] }],
  paths: {
    [`/v1/${X}/{${X}}`]: {
      parameters: [
        {
          name: X,
          in: 'path',
          required: true,
          description: X,
          example: X,
          schema: { type: 'string', pattern: X },
        },
      ],
      post: {
        operationId: X,
        summary: X,
        description: X,
        tags: [X],
        'x-fyrqo-group': `${X}/${X}`,
        'x-fyrqo-status': 'deprecated',
        'x-fyrqo-deprecated': `2026-01-01${X}`,
        'x-fyrqo-sunset': '2026-02-01',
        'x-fyrqo-successor': X,
        'x-rate-limit': { limit: 1, window: 1, key: X },
        parameters: [
          { name: X, in: 'query', description: X, schema: { type: 'string', enum: [X, `${X}2`] } },
          {
            name: X,
            in: 'header',
            required: true,
            examples: { [X]: { value: X } },
            schema: { type: 'array', items: { type: 'string' } },
          },
        ],
        requestBody: {
          description: X,
          content: {
            [`application/json; ${X}`]: {
              example: { [X]: X },
              schema: { $ref: `#/components/schemas/${X}` },
            },
          },
        },
        responses: {
          [X]: {
            description: X,
            headers: {
              [X]: { description: X, schema: { type: 'string', example: X } },
              'Cache-Control': { schema: { example: X } },
            },
            content: {
              [X]: {
                schema: {
                  type: 'object',
                  properties: { [X]: { type: X, format: X, description: X, default: X } },
                },
              },
            },
          },
        },
      },
    },
    [`/v2/${X}`]: { get: { operationId: `${X}-2`, responses: { 200: { description: X } } } },
  },
  webhooks: {
    [X]: {
      post: {
        operationId: X,
        summary: X,
        requestBody: {
          content: {
            'application/json': { schema: { type: 'object', properties: { [X]: { const: X } } } },
          },
        },
        responses: {},
      },
    },
  },
  components: {
    schemas: {
      [X]: {
        type: 'object',
        description: X,
        title: X,
        properties: { [X]: { type: 'string', examples: [X] } },
        oneOf: [{ type: 'string', enum: [X] }],
      },
    },
    securitySchemes: {
      [X]: { type: 'apiKey', in: X, name: X, description: X },
      b: { type: 'http', scheme: X, bearerFormat: X },
    },
  },
}

const options = {
  title: X,
  logo: X,
  favicon: X,
  theme: { stylesheet: X },
  services: [
    { title: X, href: X, current: true },
    { title: X, href: `javascript:${X}` },
  ],
  client: X,
}

test('no string from the document or the options can add markup or script', () => {
  const html = renderApiDocs(doc, options)
  // The payload never appears unescaped: no element, no attribute break-out, no closed script.
  expect(html).not.toContain('<img src=x')
  // The logo is the one image, its address escaped.
  expect(html.match(/<img /g)?.length).toBe(1)
  expect(html).not.toContain('<script>alert')
  expect(html).not.toMatch(/="[^"]*"'>/)
  expect(html.match(/<script\b/gi)?.length).toBe(2)
  expect(html.match(/<\/script\s*>/gi)?.length).toBe(2)
  // It is there, escaped, as text.
  expect(html).toContain('&quot;&#39;&gt;&lt;img src=x onerror=alert(1)&gt;')
  // Description links only to safe addresses.
  expect(html).not.toContain('href="javascript:')
  expect(html).toContain('[a](javascript:alert(3))')
})

test('ids made from names hold only word characters and dashes', () => {
  const html = renderApiDocs(doc, options)
  for (const [, id] of html.matchAll(/ id="([^"]*)"/g)) expect(id).toMatch(/^[\w-]+$/)
})

test('descriptions: a safe Markdown subset over escaped text', () => {
  expect(
    prose('a **b** `<i>` *c*\nd\n\ne [x](https://x.dev?a=1&b=2) [y](/docs) [z](data:text/html,1)'),
  ).toBe(
    '<p>a <strong>b</strong> <code>&lt;i&gt;</code> <em>c</em><br>d</p><p>e <a href="https://x.dev?a=1&amp;b=2">x</a> <a href="/docs">y</a> [z](data:text/html,1)</p>',
  )
  // Marks inside code stay text; a link can't hide a script scheme behind an entity or a protocol-relative URL.
  expect(prose('`**x**` [a](javascript&#58;alert(1)) [b](//evil.example)')).toBe(
    '<p><code>**x**</code> [a](javascript&amp;#58;alert(1)) [b](//evil.example)</p>',
  )
  expect(prose(undefined)).toBe('')
})
