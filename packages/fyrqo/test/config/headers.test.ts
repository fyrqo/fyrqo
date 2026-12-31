import { describe, expect, test } from 'bun:test'
import type { Stage } from '../../src/config/env.ts'
import {
  applyHeaderRules,
  cspValue,
  hashesStyles,
  headerRules,
  inlineScripts,
  pathMatches,
  resolveSecurity,
  type SecurityConfig,
  scriptHash,
  securityRule,
} from '../../src/config/headers.ts'

describe('header rules', () => {
  test('a path matches itself and what is under it, or by prefix with *', () => {
    expect(pathMatches('/*', '/')).toBe(true)
    expect(pathMatches(`/docs${'/'.repeat(10_000)}`, '/docs', true)).toBe(true)
    expect(pathMatches(`/docs${'/'.repeat(10_000)}a`, '/docs/a')).toBe(false)
    expect(pathMatches('/docs/*', '/docs/a/b')).toBe(true)
    expect(pathMatches('/docs/*', '/docs')).toBe(false)
    expect(pathMatches('/feed.xml', '/feed.xml')).toBe(true)
    // A path is a base: it covers what is under it, by whole segments.
    expect(pathMatches('/feed.xml', '/feed.xml/x')).toBe(true)
    expect(pathMatches('/docs', '/docs/a/b')).toBe(true)
    expect(pathMatches('/doc', '/docs')).toBe(false)
    expect(pathMatches('/docs', '/docs', true)).toBe(true)
    expect(pathMatches('/docs', '/docs/a', true)).toBe(false)
  })

  test('rules apply in order; the last wins; null removes; the app keeps what it set', () => {
    const rules = headerRules({
      '/*': { 'X-A': 'all', 'X-B': 'all', 'Cache-Control': 'public, max-age=60' },
      '/docs/*': { 'X-A': 'docs', 'X-B': null },
    })
    const h = new Headers({ 'x-b': 'mine', 'x-app': '1', 'cache-control': 'no-cache' })
    applyHeaderRules(h, '/docs/x', rules, new Set(['cache-control']))
    expect(h.get('x-a')).toBe('docs')
    expect(h.has('x-b')).toBe(false)
    expect(h.get('x-app')).toBe('1')
    // A framework default gives way to a rule.
    expect(h.get('cache-control')).toBe('public, max-age=60')
    const own = new Headers({ 'cache-control': 'private' })
    applyHeaderRules(own, '/', rules)
    expect(own.get('cache-control')).toBe('private')
  })
})

describe('security', () => {
  test('the default Permissions-Policy names only features browsers know', () => {
    // An unknown feature is a console warning in every document and frame (browsing-topics, after the Topics API).
    const policy = securityRule({ permissionsPolicy: true }, 'production', []).set[
      'Permissions-Policy'
    ]
    expect(policy).toBe('camera=(), microphone=(), geolocation=(), payment=(), usb=()')
  })

  test('by default none; nosniff and a referrer policy when asked, or with the strict preset', () => {
    expect(securityRule(undefined, 'production', []).set).toEqual({})
    expect(
      securityRule({ contentTypeOptions: false, referrerPolicy: false }, 'production', []).set,
    ).toEqual({})
    expect(
      securityRule(
        { contentTypeOptions: 'nosniff', referrerPolicy: 'no-referrer' },
        'production',
        [],
      ).set,
    ).toEqual({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' })
    const strict = securityRule({ preset: 'strict' }, 'production', []).set
    expect(strict['X-Content-Type-Options']).toBe('nosniff')
    expect(strict['Referrer-Policy']).toBe('strict-origin-when-cross-origin')
    // A key the app sets wins over the preset.
    const own = securityRule({ preset: 'strict', referrerPolicy: false }, 'production', []).set
    expect(own['Referrer-Policy']).toBeUndefined()
  })

  test('every header when asked for, with the defaults', () => {
    const set = securityRule(
      {
        hsts: true,
        frameOptions: 'DENY',
        crossOriginOpenerPolicy: true,
        permissionsPolicy: { camera: [], geolocation: ['self'] },
        csp: true,
      },
      'production',
      ["'sha256-x'"],
    ).set
    expect(set['Strict-Transport-Security']).toBe('max-age=63072000; includeSubDomains')
    expect(set['X-Frame-Options']).toBe('DENY')
    expect(set['Cross-Origin-Opener-Policy']).toBe('same-origin')
    expect(set['Permissions-Policy']).toBe('camera=(), geolocation=(self)')
    expect(set['Content-Security-Policy']).toContain("script-src 'self' 'sha256-x'")
    expect(set['Content-Security-Policy']).toContain("frame-ancestors 'none'")
    // `blob:`: a picture that the page's own code makes, such as the preview of a chosen file.
    expect(set['Content-Security-Policy']).toContain("img-src 'self' data: blob:;")
  })

  test('the CSP only reports in dev unless asked for there; report-only on request', () => {
    const tried = securityRule({ preset: 'strict' }, 'dev', []).set
    expect(tried['Content-Security-Policy']).toBeUndefined()
    expect(tried['Content-Security-Policy-Report-Only']).toBe(
      securityRule({ preset: 'strict' }, 'production', []).set['Content-Security-Policy'],
    )
    const later = securityRule({ csp: { production: true } }, 'dev', []).set
    expect(Object.keys(later)).toEqual([])
    expect(
      securityRule({ csp: { dev: true } }, 'dev', []).set['Content-Security-Policy'],
    ).toBeDefined()
    expect(
      securityRule({ csp: true, cspReportOnly: true }, 'production', []).set[
        'Content-Security-Policy-Report-Only'
      ],
    ).toBeDefined()
  })

  test('directives replace or drop the defaults; hashes join script-src', () => {
    const v = cspValue({ 'img-src': ["'self'", 'https://img.example.com'], 'form-action': false }, [
      "'sha256-a'",
    ])
    expect(v).toContain("img-src 'self' https://img.example.com")
    expect(v).not.toContain('form-action')
    expect(v).toContain("script-src 'self' 'sha256-a'")
    expect(v.startsWith("default-src 'self'; ")).toBe(true)
  })

  test('style hashes respect the element directive, disabled policies, stages and attributes', () => {
    const hash = "'sha256-style'"
    const policy = { 'style-src-elem': ["'self'"], 'style-src-attr': ["'none'"] }
    const config = { csp: { production: policy }, cspReportOnly: true }
    expect(hashesStyles(config, 'production')).toBe(true)
    expect(hashesStyles(config, 'dev')).toBe(false)
    const csp = securityRule(config, 'production', [], [hash]).set[
      'Content-Security-Policy-Report-Only'
    ]
    expect(csp).toContain(`style-src-elem 'self' ${hash}`)
    expect(csp).toContain("style-src 'self' 'unsafe-inline';")
    expect(csp).toContain("style-src-attr 'none'")
    for (const value of [[], ["'none'"], ["'unsafe-inline'", "'self'"], ["'nonce-owned'"]]) {
      const explicit = { 'style-src': ["'self'"], 'style-src-elem': value }
      expect(cspValue(explicit, [], undefined, [hash])).not.toContain(hash)
      expect(hashesStyles({ csp: explicit }, 'production')).toBe(false)
    }
    expect(cspValue(true, [], undefined, [hash])).toBe(cspValue(true, []))
    expect(hashesStyles({ csp: false }, 'production')).toBe(false)
  })

  test('hashes: the inline scripts that run, as CSP hashes them', async () => {
    const head =
      '<script>a()</script><script src="/x.js"></script><script type="application/ld+json">{}</script><script type="module">b()</script>'
    expect(inlineScripts(head)).toEqual(['a()', 'b()'])
    // An end tag with a space or in capitals ends the script, as in the browser.
    expect(inlineScripts('<script>a()</script ><p>x</p><SCRIPT>b()</SCRIPT\n>')).toEqual([
      'a()',
      'b()',
    ])
    // echo -n 'a()' | openssl dgst -sha256 -binary | base64
    expect(await scriptHash('a()')).toBe(`'sha256-${await b64('a()')}'`)
  })
})

async function b64(text: string): Promise<string> {
  const hash = new Bun.CryptoHasher('sha256').update(text).digest('base64')
  return hash
}

describe("security.preset: 'strict'", () => {
  const headers = (security: SecurityConfig, stage: Stage = 'production') =>
    securityRule(security, stage, ["'sha256-x'"]).set

  test('every option not set takes its strictest value', () => {
    const set = headers({ preset: 'strict' })
    expect(set['X-Frame-Options']).toBe('DENY')
    expect(set['Cross-Origin-Opener-Policy']).toBe('same-origin')
    expect(set['Cross-Origin-Resource-Policy']).toBe('same-origin')
    expect(set['Strict-Transport-Security']).toContain('preload')
    expect(set['Permissions-Policy']).toContain('camera=()')
    const csp = set['Content-Security-Policy'] ?? ''
    for (const d of [
      "base-uri 'none'",
      "frame-ancestors 'none'",
      "object-src 'none'",
      "require-trusted-types-for 'script'",
      'trusted-types fyrqo',
      "script-src 'self' 'sha256-x'",
    ])
      expect(csp).toContain(d)
    expect(csp).not.toContain("script-src 'self' 'unsafe-inline'")
    expect(resolveSecurity({ preset: 'strict' }).sri).toBe(true)
  })

  test("the app's own options win; its CSP directives change the strict policy", () => {
    const set = headers({
      preset: 'strict',
      frameOptions: 'SAMEORIGIN',
      hsts: false,
      csp: { 'trusted-types': ['fyrqo', 'sanitize'], 'img-src': ["'self'", 'https:'] },
    })
    expect(set['X-Frame-Options']).toBe('SAMEORIGIN')
    expect(set['Strict-Transport-Security']).toBeUndefined()
    // For this host alone (docs/guide/security.md): not on the preload list either, which takes whole domains.
    const host = headers({ preset: 'strict', hsts: { includeSubDomains: false } })
    expect(host['Strict-Transport-Security']).toBe('max-age=63072000')
    const csp = set['Content-Security-Policy'] ?? ''
    expect(csp).toContain('trusted-types fyrqo sanitize')
    expect(csp).toContain("img-src 'self' https:")
    expect(csp).toContain("require-trusted-types-for 'script'")
    expect(headers({ preset: 'strict', csp: false })['Content-Security-Policy']).toBeUndefined()
    // Per stage: each stage's policy is the strict one, and dev still has none unless asked.
    const staged: SecurityConfig = { preset: 'strict', csp: { production: true } }
    expect(headers(staged)['Content-Security-Policy']).toContain('trusted-types fyrqo')
    expect(headers(staged, 'dev')['Content-Security-Policy']).toBeUndefined()
  })
})
