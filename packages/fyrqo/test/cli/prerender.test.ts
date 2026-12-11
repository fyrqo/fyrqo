import { afterAll, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { prerenderPages } from '../../src/cli/prerender.ts'

const root = mkdtempSync(join(tmpdir(), 'fyrqo-prerender-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

/** A server entry: the routes as `fyrqo build` bundles them, and a handler echoing the URL. */
function entry(dir: string, routes: string, options = '{}'): string {
  const file = join(dir, 'entry.ts')
  writeFileSync(
    file,
    `export const routes = ${routes}
export const options = ${options}
export async function handler(req) {
  const url = new URL(req.url)
  return new Response('ts:' + url.host + url.pathname + url.search, { headers: { 'content-type': 'text/html' } })
}
`,
  )
  return file
}

/** A stand-in for the Rust binary's `app render <dir>`: writes each job's URL to its file. */
function fakeBinary(dir: string): string {
  const file = join(dir, 'app')
  writeFileSync(
    file,
    `#!/usr/bin/env bun
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
const [cmd, out] = process.argv.slice(2)
if (cmd !== 'render') process.exit(2)
for (const job of JSON.parse(await Bun.stdin.text())) {
  mkdirSync(dirname(join(out, job.file)), { recursive: true })
  writeFileSync(join(out, job.file), 'rust:' + job.path)
}
`,
  )
  chmodSync(file, 0o755)
  return file
}

const routes = `[
  { id: '/', pattern: '/', layouts: [], page: { prerender: true } },
  { id: '/titles/[slug]', pattern: '/titles/[slug]', layouts: [], page: { prerender: true, entries: () => [{ slug: 'a' }, { slug: 'b' }] } },
  { id: '/live', pattern: '/live', layouts: [], page: {} },
]`

test('the Rust build prerenders the same pages, dynamic entries included', async () => {
  for (const runtime of ['ts', 'rust'] as const) {
    const dir = mkdtempSync(join(root, `${runtime}-`))
    const client = join(dir, 'client')
    mkdirSync(client)
    const native = runtime === 'rust' ? { binary: fakeBinary(dir), outDir: dir } : undefined
    const written = await prerenderPages(entry(dir, routes), client, () => {}, native)
    expect(written).toEqual(['/', '/titles/a', '/titles/b'])
    for (const [path, file] of [
      ['/', 'index.html'],
      ['/titles/a', 'titles/a.html'],
      ['/titles/b', 'titles/b.html'],
    ] as const)
      expect(readFileSync(join(client, file), 'utf8')).toBe(
        runtime === 'rust' ? `rust:${path}` : `ts:localhost${path}`,
      )
  }
})
