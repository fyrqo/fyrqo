import { expect, test } from 'bun:test'
import { openapiDocument } from '../../src/openapi/document.ts'
import { apiDts } from '../../src/openapi/paths-ts.ts'
import { s } from '../../src/openapi/schema.ts'

const Order = s.object({ id: s.string(), total: s.number() }).named('Order')

const doc = openapiDocument([], {
  info: { title: 'Shop', version: '1' },
  webhooks: {
    'order.paid': {
      payload: s.object({ type: s.literal('order.paid'), data: Order }),
      summary: 'An order was paid',
      tags: ['orders'],
    },
    'order.cancelled': {
      payload: { type: 'object', properties: { reason: { type: 'string' } } },
      operationId: 'cancelled',
      deprecated: true,
    },
  },
})

test("api.webhooks: the document's webhooks, one post each, the Standard Webhooks headers listed", () => {
  const webhooks = doc.webhooks
  expect(Object.keys(webhooks ?? {})).toEqual(['order.cancelled', 'order.paid'])
  expect(doc).toMatchObject({
    webhooks: {
      'order.paid': {
        post: {
          tags: ['orders'],
          summary: 'An order was paid',
          operationId: 'orderPaid',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { data: { $ref: '#/components/schemas/Order' } },
                },
              },
            },
          },
          responses: { '2XX': { description: 'Received.' } },
        },
      },
      'order.cancelled': { post: { operationId: 'cancelled', deprecated: true } },
    },
    // A named payload schema is a component, as an endpoint's is.
    components: { schemas: { Order: { type: 'object' } } },
  })
  expect(doc).toMatchObject({
    webhooks: {
      'order.paid': {
        post: {
          parameters: ['webhook-id', 'webhook-timestamp', 'webhook-signature'].map((name) => ({
            name,
            in: 'header',
            required: true,
            schema: { type: 'string' },
          })),
        },
      },
    },
  })
})

test('no webhooks, no section', () => {
  expect('webhooks' in openapiDocument([], { info: { title: 'T', version: '1' } })).toBe(false)
  expect(
    'webhooks' in openapiDocument([], { info: { title: 'T', version: '1' }, webhooks: {} }),
  ).toBe(false)
})

test('ApiWebhooks types each payload by event name', () => {
  const dts = apiDts(doc)
  expect(dts).toContain('  interface ApiWebhooks {\n')
  expect(dts).toContain('    "order.paid": {\n')
  expect(dts).toContain('data: ApiSchemas["Order"]')
  expect(dts).toContain('    "order.cancelled": {\n      reason?: string\n    }\n')
  expect(apiDts(openapiDocument([], { info: { title: 'T', version: '1' } }))).not.toContain(
    'ApiWebhooks',
  )
})
