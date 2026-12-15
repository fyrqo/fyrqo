import { describe, expect, test } from 'bun:test'
import { renderApiDocs } from '../../src/api-docs/index.ts'
import { type Group, readModel } from '../../src/api-docs/model.ts'

const ok = { responses: { 200: { description: 'OK' } } }
const op = (id: string, extra: Record<string, unknown> = {}) => ({
  operationId: id,
  ...ok,
  ...extra,
})

/** Each group as `name[ops](children)`, in page order. */
const shape = (g: Group): string =>
  `${g.name}[${g.ops.map((o) => o.id).join(',')}](${g.children.map(shape).join(' ')})`

describe('groups', () => {
  test('`x-fyrqo-group` nests to any depth; groups and operations keep their order', () => {
    const doc = {
      openapi: '3.2.1',
      info: { title: 'A', version: '1' },
      'x-fyrqo-groups': [
        { name: 'Billing', order: 2, description: 'Money **in**.' },
        { name: 'Accounts', order: 1 },
        { name: 'Billing/Invoices/Lines', description: 'Each line.' },
      ],
      paths: {
        '/a': { get: op('first', { 'x-fyrqo-group': 'Billing/Invoices' }) },
        '/b': { get: op('second', { 'x-fyrqo-group': 'Billing/Invoices', 'x-fyrqo-order': 1 }) },
        '/c': { get: op('line', { 'x-fyrqo-group': 'Billing / Invoices / Lines' }) },
        '/d': { get: op('me', { 'x-fyrqo-group': 'Accounts' }) },
        '/e': { get: op('loose', { 'x-fyrqo-group': 'Zeta' }) },
      },
    }
    const model = readModel(doc, 'folders')
    expect(shape(model.root)).toBe(
      '[](Accounts[me]() Billing[](Invoices[second,first](Lines[line]())) Zeta[loose]())',
    )
    const html = renderApiDocs(doc)
    // Headings follow the depth; descriptions are rendered; each group can be collapsed in the navigation.
    expect(html).toContain('<h2 class="fq-group-h" id="g-Billing-h">Billing')
    expect(html).toContain('<h3 class="fq-group-h" id="g-Billing-Invoices-h">Invoices')
    expect(html).toContain('<h4 class="fq-group-h" id="g-Billing-Invoices-Lines-h">Lines')
    expect(html).toContain('<p class="fq-lead">Money <strong>in</strong>.</p>')
    expect(html).toContain('<p class="fq-lead">Each line.</p>')
    expect(html).toContain('<li><details open><summary>Lines</summary>')
    expect(html.indexOf('id="g-Accounts"')).toBeLessThan(html.indexOf('id="g-Billing"'))
  })

  test('without a group, folders: below the folders every path shares, versions left out', () => {
    const doc = {
      paths: {
        '/api/v1/users': { get: op('list') },
        '/api/v1/users/{id}': { get: op('get') },
        '/api/v1/users/{id}/posts': { get: op('posts') },
        '/api/v1/health': { get: op('health') },
      },
      'x-fyrqo-groups': [{ path: '/api/v1/users', description: 'People.', order: 0 }],
    }
    const model = readModel(doc, 'folders')
    expect(shape(model.root)).toBe('[](users[list,get](posts[posts]()) health[health]())')
    expect(model.root.children[0]?.description).toBe('People.')
    // `paths` is the old name of `folders`.
    expect(shape(readModel(doc, 'paths').root)).toBe(shape(model.root))
  })

  test('by tag, with OpenAPI 3.2 `parent` nesting, tag order and descriptions', () => {
    const doc = {
      tags: [
        { name: 'shop', description: 'The shop.' },
        { name: 'orders', parent: 'shop', summary: 'Orders.' },
      ],
      paths: {
        '/x': { get: op('untagged') },
        '/o': { get: op('order', { tags: ['orders'] }) },
        '/s': { get: op('home', { tags: ['shop'] }) },
        '/g': { get: op('grouped', { tags: ['shop'], 'x-fyrqo-group': 'Other' }) },
      },
    }
    const model = readModel(doc, 'tags')
    expect(shape(model.root)).toBe('[untagged](shop[home](orders[order]()) Other[grouped]())')
    expect(model.root.children[0]?.description).toBe('The shop.')
    expect(model.root.children[0]?.children[0]?.description).toBe('Orders.')
  })

  test('hidden: an operation, or a whole group, is left off the page', () => {
    const doc = {
      'x-fyrqo-groups': [{ name: 'Internal', hidden: true }],
      paths: {
        '/a': { get: op('shown') },
        '/b': { get: op('secret', { 'x-fyrqo-hidden': true, summary: 'Secret op' }) },
        '/c': { get: op('internal', { 'x-fyrqo-group': 'Internal/Deep', summary: 'Inside' }) },
      },
    }
    const html = renderApiDocs(doc)
    expect(html).toContain('id="shown"')
    for (const gone of ['secret', 'Secret op', 'internal', 'Inside', 'Internal'])
      expect(html).not.toContain(gone)
    expect(readModel(doc, 'folders').ops.map((o) => o.id)).toEqual(['shown'])
  })

  test('an empty document says how to add endpoints', () => {
    expect(renderApiDocs({ info: { title: 'Empty' } })).toContain('No endpoints are documented yet')
  })
})
