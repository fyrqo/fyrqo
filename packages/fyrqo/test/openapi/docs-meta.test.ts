import { expect, test } from 'bun:test'
import type { RouteDef } from '#router'
import { DocsCollector, readDocs } from '../../src/openapi/docs-meta.ts'
import { openapiDocument, route } from '../../src/openapi/index.ts'

const ok = async () => new Response('{}')

// Two layouts: the root one (no `docs`) and `api/billing`'s, which covers everything below it.
const billing = { docs: { description: 'Money in.', order: 1, status: 'beta' } }
const internal = { docs: { group: 'Internal', hidden: true } }

const routes = [
  {
    id: 'api/billing/invoices',
    pattern: '/v1/api/billing/invoices',
    layouts: [],
    ruleLayouts: [{}, billing],
    layoutIds: ['+layout', 'api/billing/+layout'],
    endpoint: {
      GET: route({ summary: 'List invoices', group: 'Billing/Invoices' }, ok),
      POST: route({ status: 'live', successor: 'createInvoiceV2' }, ok),
      docs: { order: 3, description: 'Invoices, issued and paid.' },
    },
  },
  {
    id: 'api/billing/refunds',
    pattern: '/v1/api/billing/refunds',
    layouts: [],
    ruleLayouts: [{}, billing],
    layoutIds: ['+layout', 'api/billing/+layout'],
    endpoint: {
      GET: route({ deprecated: '2026-06-01', sunset: new Date('2027-01-31T00:00:00Z') }, ok),
      docs: { status: 'deprecated' },
    },
  },
  {
    id: 'api/(internal)/health',
    pattern: '/v1/api/health',
    layouts: [],
    ruleLayouts: [{}, internal],
    layoutIds: ['+layout', 'api/(internal)/+layout'],
    endpoint: { GET: ok, docs: { status: 'sunsetting' } },
  },
  {
    id: 'api/old',
    pattern: '/v1/api/old',
    layouts: [],
    endpoint: { GET: route({ deprecated: true }, ok) },
  },
] as unknown as RouteDef[]

test('route() and `docs` exports become `x-fyrqo-*` fields; layouts cover what is below them', () => {
  const warnings: string[] = []
  const warn = console.warn
  console.warn = (m: string) => void warnings.push(m)
  // biome-ignore lint/suspicious/noExplicitAny: walking the generated document.
  let doc: Record<string, any>
  try {
    doc = openapiDocument(routes, { info: { title: 'T', version: '1' } })
  } finally {
    console.warn = warn
  }
  const invoices = doc.paths['/v1/api/billing/invoices']
  expect(invoices.get).toMatchObject({
    summary: 'List invoices',
    description: 'Invoices, issued and paid.',
    'x-fyrqo-group': 'Billing/Invoices',
    'x-fyrqo-order': 3,
    'x-fyrqo-status': 'beta',
  })
  // The route's own status wins over its layout's.
  expect(invoices.post['x-fyrqo-status']).toBe('live')
  expect(invoices.post['x-fyrqo-successor']).toBe('createInvoiceV2')
  expect(invoices.post.deprecated).toBeUndefined()
  // Deprecated: the status sets the OpenAPI flag too.
  const refunds = doc.paths['/v1/api/billing/refunds'].get
  expect(refunds['x-fyrqo-status']).toBe('deprecated')
  expect(refunds.deprecated).toBe(true)
  expect(refunds['x-fyrqo-group']).toBeUndefined()
  // Its dates, as the page reads them (the answers carry them as `Deprecation` and `Sunset`).
  expect(refunds['x-fyrqo-deprecated']).toBe('2026-06-01T00:00:00.000Z')
  expect(refunds['x-fyrqo-sunset']).toBe('2027-01-31T00:00:00.000Z')
  // Hidden from the page, still in the document; a status that isn't one is said and left out.
  const health = doc.paths['/v1/api/health'].get
  expect(health['x-fyrqo-hidden']).toBe(true)
  expect(health['x-fyrqo-group']).toBe('Internal')
  expect(health['x-fyrqo-status']).toBeUndefined()
  expect(warnings).toEqual([
    '[fyrqo] api/(internal)/health: docs.status "sunsetting" is none of live, beta, experimental, deprecated, retired; it is left out.',
  ])
  // `route({ deprecated })` alone: the flag, no status.
  expect(doc.paths['/v1/api/old'].get.deprecated).toBe(true)
  expect(doc.paths['/v1/api/old'].get['x-fyrqo-status']).toBeUndefined()
  // The billing layout describes its folder, under the prefix its routes are mounted at, once.
  expect(doc['x-fyrqo-groups']).toEqual([
    { path: '/v1/api/billing', order: 1, description: 'Money in.', status: 'beta' },
  ])
})

test('no `docs` and no lifecycle: the document is what it was', () => {
  const plain = [
    { id: 'a', pattern: '/a', layouts: [], endpoint: { GET: ok } },
  ] as unknown as RouteDef[]
  const doc = openapiDocument(plain, { info: { title: 'T', version: '1' } })
  expect(doc['x-fyrqo-groups']).toBeUndefined()
  expect(JSON.stringify(doc)).not.toContain('x-fyrqo')
})

test('readDocs keeps the fields with the right types', () => {
  const said: string[] = []
  expect(
    readDocs(
      { group: ' A/B ', order: 'x', description: 1, hidden: 'yes', status: 'beta', successor: 's' },
      'f',
      (m) => said.push(m),
    ),
  ).toEqual({ group: 'A/B', status: 'beta', successor: 's' })
  expect(readDocs(null, 'f', (m) => said.push(m))).toBeUndefined()
  expect(said).toEqual([])
  const named = new DocsCollector(() => {})
  const r = {
    id: 'x/y',
    pattern: '/x/y',
    layouts: [],
    ruleLayouts: [{ docs: { group: 'Named', description: 'By name.' } }],
    layoutIds: ['x/+layout'],
  } as unknown as RouteDef
  expect(named.operation(r, {})).toEqual({ 'x-fyrqo-group': 'Named' })
  expect(named.described()).toEqual([{ name: 'Named', description: 'By name.' }])
})

test('api.version is the document’s `x-fyrqo-version`, which the page reads', () => {
  const plain = [
    { id: 'v1/a', pattern: '/v1/a', layouts: [], endpoint: { GET: ok } },
  ] as unknown as RouteDef[]
  const version = { header: 'Api-Version', path: '/v{version}', default: '1' }
  const doc = openapiDocument(plain, { info: { title: 'T', version: '1' }, version })
  expect(doc['x-fyrqo-version']).toEqual(version)
})
