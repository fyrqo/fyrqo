/**
 * Body codecs compiled to Rust (RFC 0031 §6): `codecs` in src/hooks.ts are the TS runtime's and left out; the crates'
 * `#[fyrqo::codec("type")]` types serve their types; a TS codec with no Rust half is a warning, never an error.
 */
import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { compileRustApp } from '../../src/compiler/rust/index.ts'

async function compile(
  files: Record<string, string>,
  codecs: { type: string; path: string }[] = [],
) {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-rs-codecs-'))
  for (const [f, s] of Object.entries(files)) {
    mkdirSync(dirname(join(root, f)), { recursive: true })
    writeFileSync(join(root, f), s)
  }
  const crates = [{ ident: 'app_server', exports: [], codecs }]
  return compileRustApp({ root, srcDir: join(root, 'src'), crates })
}

const HOOKS = `import type { Codec } from 'fyrqo/server'
import { msgpack } from 'some-msgpack-codec'
import { csv } from './csv.ts'

const lines = {
  type: 'application/x-ndjson',
  decode: (body: Uint8Array) => new TextDecoder().decode(body).split('\\n').filter(Boolean).map((l) => JSON.parse(l)),
  encode: (data: unknown[]) => data.map((v) => JSON.stringify(v)).join('\\n'),
} satisfies Codec<unknown[]>

export const codecs = [lines, csv, msgpack]
`
const CSV = `export const csv = {
  type: 'text/csv',
  decode(body: Uint8Array) { return new TextDecoder().decode(body).split(',') },
  encode(data: string[]) { return data.join(',') },
}
`
const ENDPOINT = `import { json, redirect } from 'fyrqo/server'
export async function GET(ctx) {
  if (ctx.url.searchParams.get('json')) return json({ n: 1 })
  if (ctx.url.searchParams.get('away')) return redirect('/')
  return [{ n: 1 }, { n: 2 }]
}
`

test('with codecs: data returned is written by Accept; the TS codecs are left out, and named when TS-only', async () => {
  const app = await compile(
    { 'src/hooks.ts': HOOKS, 'src/csv.ts': CSV, 'src/routes/api/items/+server.ts': ENDPOINT },
    [{ type: 'application/x-ndjson', path: 'app_server::codecs::Ndjson' }],
  )
  expect(app.code).toContain('fyrqo::codec::returned(')
  // A response is answered as it is.
  expect(app.code).toContain('fyrqo::bridge::json_response(')
  expect(app.code).toContain('fyrqo::response::try_redirect(')
  // The crates' codecs, each checked against its declared type.
  expect(app.code).toContain(
    'b = b.codecs(vec![fyrqo::codec::declared("application/x-ndjson", std::sync::Arc::new(app_server::codecs::Ndjson::default()))]);',
  )
  // The TS codecs don't run in Rust: none of their code is compiled.
  expect(app.code).not.toContain('TextDecoder')
  expect(app.tsOnly).toEqual([
    expect.stringContaining('codec `csv` (text/csv) in src/hooks.ts has no Rust half'),
    expect.stringContaining('codec `msgpack` in src/hooks.ts has no Rust half'),
  ])
})

test('without codecs: an endpoint returns a Response, as before, and nothing is said', async () => {
  const files = { 'src/routes/api/items/+server.ts': ENDPOINT }
  await expect(compile(files)).rejects.toThrow('Endpoints return `json(data)`')
  const app = await compile({
    'src/routes/api/items/+server.ts': 'export const GET = () => new Response("x")',
  })
  expect(app.code).not.toContain('b.codecs(')
  expect(app.tsOnly).toEqual([])
})
