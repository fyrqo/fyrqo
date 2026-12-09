import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  bundle,
  headersFile,
  IMMUTABLE_HEADERS,
  staticPathRules,
  withNoTransform,
  writeHeaders,
} from '../src/index.ts'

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

test('headers file: immutable build files by default; no-transform on pages when asked, never on build files (Cloudflare would not compress them)', async () => {
  expect(headersFile()).toBe(IMMUTABLE_HEADERS)
  const text = headersFile({ noTransform: true })
  // The build files' rule comes after the one for every path and takes its Cache-Control back.
  expect(text.indexOf('/*')).toBeLessThan(text.indexOf('/_fyrqo/*'))
  expect(text).toContain(
    '/_fyrqo/*\n  ! Cache-Control\n  Cache-Control: public, max-age=31536000, immutable\n',
  )
  const plain = withNoTransform(new Response('x'))
  expect(plain.headers.get('cache-control')).toBe('no-transform')
  const cached = withNoTransform(
    new Response('x', { headers: { 'cache-control': 'public, max-age=60' } }),
  )
  expect(cached.headers.get('cache-control')).toBe('public, max-age=60, no-transform')
  expect(await cached.text()).toBe('x')
  const already = new Response('x', { headers: { 'cache-control': 'no-transform' } })
  expect(withNoTransform(already)).toBe(already)
})

test("writeHeaders keeps the app's own _headers rules, after ours", () => {
  const out = mkdtempSync(join(tmpdir(), 'fyrqo-headers-'))
  const own = '/*\n  X-Frame-Options: SAMEORIGIN\n'
  writeFileSync(join(out, '_headers'), own)
  writeHeaders(out, { noTransform: true })
  const text = readFileSync(join(out, '_headers'), 'utf8')
  expect(text.startsWith(headersFile({ noTransform: true }))).toBe(true)
  expect(text.endsWith(own)).toBe(true)
  // Written again into the same folder: the app's rules are not repeated.
  writeHeaders(out, { noTransform: true })
  expect(readFileSync(join(out, '_headers'), 'utf8')).toBe(text)
  // No file of the app's own: only ours.
  rmSync(join(out, '_headers'))
  writeHeaders(out)
  expect(readFileSync(join(out, '_headers'), 'utf8')).toBe(IMMUTABLE_HEADERS)
  rmSync(out, { recursive: true })
})
