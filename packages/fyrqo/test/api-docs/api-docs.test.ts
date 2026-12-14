import { expect, test } from 'bun:test'
import { renderApiDocs } from '../../src/api-docs/index.ts'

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
        responses: {
          200: {
            description: 'OK',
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
  expect(html).toContain('<section class="fq-op" id="getUser"')
  expect(html).toContain('<span class="fq-m fq-m-get">GET</span> <code>/api/users/{id}</code>')
  expect(html).toContain('<strong>bearer</strong> (bearer auth)')
  expect(html).toContain(
    '<code class="fq-name">email</code> <span class="fq-type">string (email)</span> <span class="fq-req">required</span>',
  )
  expect(html).toContain('≥ 0')
  // Samples are escaped as all page text is (`'` too), and read the same.
  expect(html).toContain('curl -X POST &#39;https://api.example.com/api/users&#39;')
  expect(html).toContain('&quot;email&quot;: &quot;user@example.com&quot;')
  expect(html).toContain('api.get(&#39;/api/users/{id}&#39;, { params: { id: &#39;…&#39; } })')
  expect(html).not.toContain('>fetch<')
  expect(html).toContain('data-method="POST" data-path="/api/users"')
  expect(renderApiDocs(doc, { tryIt: false })).not.toContain('fq-try">')
})
