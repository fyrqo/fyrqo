import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
    ]) {
      mkdirSync(join(dir, f, '..'), { recursive: true })
      writeFileSync(join(dir, f), '')
    }
    expect(staticPathRules(dir, 90, ['/', '/about', '/blog/post']).sort()).toEqual(
      [
        '/',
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
      ['/_fyrqo/*', '/about.html', '/blog/*', '/favicon.svg', '/images/*', '/index.html'].sort(),
    )
    expect(staticPathRules(dir, 2).length).toBe(2)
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
