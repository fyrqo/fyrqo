import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bundle, staticPathRules } from '../src/index.ts'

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
