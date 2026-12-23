import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { endpointRules } from '#adapters/utils/endpoints'
import {
  bundle,
  headersFile,
  staticPathRules,
  writeHeaders,
} from '../../../src/adapters/utils/index.ts'

/** Without rules from the build, only the hashed files' caching: no security header is sent unasked. */
const IMMUTABLE = '/_fyrqo/*\n  Cache-Control: public, max-age=31536000, immutable\n'

test('static rules: files and folders, prerendered pages by URL, server-rendered folders kept open', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fyrqo-rules-'))
  try {
    for (const f of [
      'index.html',
      'about.html',
      'favicon.svg',
      'images/a.png',
      'blog/post.html',
      'blog/cover.png',
      '_fyrqo/x.js',
      '.well-known/security.txt',
      '.git/config',
      '.env',
    ]) {
      mkdirSync(join(dir, f, '..'), { recursive: true })
      writeFileSync(join(dir, f), '')
    }
    expect(staticPathRules(dir, 90, ['/', '/about', '/blog/post']).sort()).toEqual(
      [
        '/',
        '/.well-known/*',
        '/_fyrqo/*',
        '/about',
        '/blog/cover.png',
        '/blog/post',
        '/favicon.svg',
        '/images/*',
      ].sort(),
    )
    // Without prerendered pages, folders are whole rules (and html files are plain files).
    expect(staticPathRules(dir).sort()).toEqual(
      [
        '/.well-known/*',
        '/_fyrqo/*',
        '/about.html',
        '/blog/*',
        '/favicon.svg',
        '/images/*',
        '/index.html',
      ].sort(),
    )
    expect(staticPathRules(dir, 2).length).toBe(2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('static rules name a file by its address, as a browser asks for it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fyrqo-rules-'))
  try {
    for (const f of [
      'ar/حول.html',
      'ar/صور/a.png',
      'items/a b.html',
      'items/a%3Ab.html',
      'items/cover.png',
      'résumé #1 (50%).pdf',
      'photo[1].png',
      'über/logo.svg',
    ]) {
      mkdirSync(join(dir, f, '..'), { recursive: true })
      writeFileSync(join(dir, f), '')
    }
    const pages = ['/ar/%D8%AD%D9%88%D9%84', '/items/a%20b', '/items/a%3Ab', '/%C3%BCber/uns']
    expect(staticPathRules(dir, 90, pages).sort()).toEqual(
      [
        ...pages,
        '/_fyrqo/*',
        '/ar/%D8%B5%D9%88%D8%B1/*',
        '/items/cover.png',
        '/r%C3%A9sum%C3%A9%20%231%20(50%25).pdf',
        '/photo[1].png',
        // A page below it is no file here: the folder is listed file by file all the same.
        '/%C3%BCber/logo.svg',
      ].sort(),
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('bundle: wraps the server entry into one minified file, and reports build errors', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fyrqo-bundle-'))
  try {
    const serverEntry = join(dir, 'entry.js')
    writeFileSync(serverEntry, 'export const handler = () => "ok"\n')
    const ctx = { root: dir, outDir: dir, clientDir: dir, serverEntry, log: () => {} }
    await bundle(
      ctx,
      'import { handler } from __SERVER_ENTRY__\nexport default handler',
      join(dir, 'out'),
      'index.js',
      'node',
    )
    const mod = (await import(join(dir, 'out', 'index.js'))) as { default: () => string }
    expect(mod.default()).toBe('ok')
    await expect(
      bundle(ctx, 'import "./missing.js"', join(dir, 'out'), 'bad.js', 'node'),
    ).rejects.toThrow()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('headers file: hashed files cached for good, then the build rules; a later rule takes a header back first', () => {
  expect(headersFile()).toBe(IMMUTABLE)
  const text = headersFile({
    immutable: { prefix: '/assets/', cacheControl: 'public, max-age=60' },
    headers: [
      { path: '/*', set: { 'Cache-Control': 'no-cache', 'X-A': '1' } },
      { path: '/docs/*', set: { 'X-A': '2' }, remove: ['X-B'] },
      { path: '/feed.xml', set: { 'X-C': '3' } },
    ],
  })
  expect(text).toBe(
    [
      '/assets/*',
      '  Cache-Control: public, max-age=60',
      '/*',
      // /* covers /assets/*, which set Cache-Control first.
      '  ! Cache-Control',
      '  Cache-Control: no-cache',
      '  X-A: 1',
      '/docs/*',
      '  ! X-A',
      '  X-A: 2',
      '  ! X-B',
      '/feed.xml',
      '  X-C: 3',
      // A path is a base on the servers, so the host gets what is under it too.
      '/feed.xml/*',
      '  X-C: 3',
      '',
    ].join('\n'),
  )
})

test('a prerendered endpoint: a rule for what neither its name nor another rule tells the host', () => {
  const type = (value: string): Record<string, string> => ({ 'content-type': value })
  const rules = [{ path: '/', set: { 'X-A': '1' } }]
  const said = endpointRules(
    {
      '/api/plans': type('application/json;charset=utf-8'),
      '/data.json': { ...type('application/json'), 'x-a': '1' },
      '/robots.txt': type('text/plain;charset=UTF-8'),
      '/old.txt': type('text/plain; charset=iso-8859-1'),
      '/feed.xml': { ...type('application/rss+xml'), 'cache-control': 'public, max-age=60' },
      '/ar/حول': type('text/plain'),
      '/tags/c++': type('text/plain'),
      '/bytes': {},
    },
    rules,
  )
  expect(headersFile({ headers: said })).toBe(
    [
      `${IMMUTABLE}/api/plans`,
      '  content-type: application/json;charset=utf-8',
      '/old.txt',
      '  content-type: text/plain; charset=iso-8859-1',
      '/feed.xml',
      '  content-type: application/rss+xml',
      '  cache-control: public, max-age=60',
      '/ar/%D8%AD%D9%88%D9%84',
      '  content-type: text/plain',
      '/tags/c++',
      '  content-type: text/plain',
      // Cloudflare asks for the escaped address; a host that takes both for one would send the type twice.
      '/tags/c%2B%2B',
      '  ! content-type',
      '  content-type: text/plain',
      '',
    ].join('\n'),
  )
})

test("writeHeaders keeps the app's own _headers rules, after ours", () => {
  const out = mkdtempSync(join(tmpdir(), 'fyrqo-headers-'))
  const own = '/*\n  X-Frame-Options: SAMEORIGIN\n'
  writeFileSync(join(out, '_headers'), own)
  writeHeaders(out)
  const text = readFileSync(join(out, '_headers'), 'utf8')
  expect(text.startsWith(IMMUTABLE)).toBe(true)
  expect(text.endsWith(own)).toBe(true)
  // Written again into the same folder: the app's rules are not repeated.
  writeHeaders(out)
  expect(readFileSync(join(out, '_headers'), 'utf8')).toBe(text)
  // No file of the app's own: only ours.
  rmSync(join(out, '_headers'))
  writeHeaders(out)
  expect(readFileSync(join(out, '_headers'), 'utf8')).toBe(IMMUTABLE)
  rmSync(out, { recursive: true })
})
