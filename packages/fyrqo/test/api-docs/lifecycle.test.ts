import { describe, expect, test } from 'bun:test'
import { renderApiDocs } from '../../src/api-docs/index.ts'
import { readModel } from '../../src/api-docs/model.ts'

const ok = { responses: { 200: { description: 'OK' } } }
const section = (html: string, id: string): string => {
  const at = html.lastIndexOf('<section', html.indexOf(`id="${id}" data-search`))
  return html.slice(at, html.indexOf('</section>', at))
}

describe('lifecycle', () => {
  const doc = {
    paths: {
      '/live': { get: { operationId: 'live', ...ok } },
      '/beta': { get: { operationId: 'beta', 'x-fyrqo-status': 'beta', ...ok } },
      '/exp': { get: { operationId: 'exp', 'x-fyrqo-status': 'experimental', ...ok } },
      '/old': {
        get: {
          operationId: 'old',
          deprecated: true,
          'x-fyrqo-status': 'deprecated',
          'x-fyrqo-deprecated': '2026-06-01',
          'x-fyrqo-sunset': '2027-01-31T00:00:00Z',
          'x-fyrqo-successor': 'GET /live',
          ...ok,
        },
      },
      '/gone': {
        get: {
          operationId: 'gone',
          'x-fyrqo-status': 'retired',
          'x-fyrqo-sunset': '2026-01-01',
          'x-fyrqo-successor': 'https://example.com/migrate',
          ...ok,
        },
      },
      // The OpenAPI flag alone, as another document has it.
      '/flagged': { get: { operationId: 'flagged', deprecated: true, ...ok } },
      '/bad': { get: { operationId: 'bad', 'x-fyrqo-status': 'sunsetting', ...ok } },
    },
  }

  test('every status: a badge (none for live), a banner, a filter and the data the script filters by', () => {
    const html = renderApiDocs(doc)
    expect(section(html, 'live')).not.toContain('fq-badge')
    expect(section(html, 'live')).not.toContain('fq-banner')
    for (const [id, status] of [
      ['beta', 'beta'],
      ['exp', 'experimental'],
      ['old', 'deprecated'],
      ['gone', 'retired'],
      ['flagged', 'deprecated'],
    ] as const) {
      const s = section(html, id)
      expect(s).toContain(`data-status="${status}"`)
      expect(s).toContain(`<span class="fq-badge fq-s-${status}">${status}</span>`)
      expect(s).toContain(`<div class="fq-banner`)
    }
    expect(section(html, 'beta')).toContain('Beta: it may still change before it is live.')
    expect(section(html, 'exp')).toContain('Experimental: it may change or go away without notice.')
    expect(section(html, 'gone')).toContain('Retired: it no longer answers.')
    // A status that isn't one is `live`.
    expect(section(html, 'bad')).toContain('data-status="live"')
    expect(html).toContain('<fieldset class="fq-status" id="fq-status"><legend>Status</legend>')
    for (const s of ['Live', 'Beta', 'Experimental', 'Deprecated', 'Retired'])
      expect(html).toContain(`</span>${s}</label>`)
  })

  test('dates: deprecated since, sunset with the time left, and the successor linked', () => {
    const html = renderApiDocs(doc)
    const old = section(html, 'old')
    expect(old).toContain('Deprecated since <time datetime="2026-06-01">2026-06-01</time>.')
    // The script adds the time left to `.fq-when`, from the date in `datetime`, when the page is read.
    expect(old).toContain(
      'Removed on <time class="fq-when" datetime="2027-01-31T00:00:00Z">2027-01-31</time>.',
    )
    expect(old).toContain('Use <a href="#live"><code>GET /live</code></a> instead.')
    expect(old).toContain('fq-op-deprecated')
    // Its own dates are those `route({ deprecated, sunset })` sends as headers.
    expect(old).toContain('Its answers say so in <code>Deprecation</code> and <code>Sunset</code>.')
    const gone = section(html, 'gone')
    expect(gone).toContain('Removed <time class="fq-when" datetime="2026-01-01">2026-01-01</time>.')
    expect(gone).toContain(
      'Use <a href="https://example.com/migrate">https://example.com/migrate</a> instead.',
    )
  })

  test('a successor that is an operation id, and one that is neither', () => {
    const html = renderApiDocs({
      paths: {
        '/a': { get: { operationId: 'a', 'x-fyrqo-successor': 'b', ...ok } },
        '/b': { get: { operationId: 'b', 'x-fyrqo-successor': 'javascript:alert(1)', ...ok } },
      },
    })
    expect(section(html, 'a')).toContain('Use <a href="#b"><code>GET /b</code></a> instead.')
    expect(section(html, 'b')).toContain('Use <code>javascript:alert(1)</code> instead.')
  })

  test("a group's status covers its operations; its banner is said once", () => {
    const doc = {
      'x-fyrqo-groups': [{ name: 'Labs', status: 'experimental' }],
      paths: {
        '/a': { get: { operationId: 'a', 'x-fyrqo-group': 'Labs', ...ok } },
        '/b': {
          get: { operationId: 'b', 'x-fyrqo-group': 'Labs/Deep', 'x-fyrqo-status': 'beta', ...ok },
        },
      },
    }
    expect(readModel(doc, 'folders').ops.map((o) => o.life.status)).toEqual([
      'experimental',
      'beta',
    ])
    const html = renderApiDocs(doc)
    expect(html).toContain(
      'id="g-Labs-h">Labs <span class="fq-badge fq-s-experimental">experimental</span>',
    )
    expect(section(html, 'a')).toContain('fq-badge fq-s-experimental')
    expect(section(html, 'a')).not.toContain('fq-banner')
    expect(section(html, 'b')).toContain('Beta: it may still change')
  })

  test('one status only: no filter', () => {
    expect(renderApiDocs({ paths: { '/a': { get: ok } } })).not.toContain('id="fq-status"')
  })
})
