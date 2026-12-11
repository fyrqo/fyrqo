import { expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import { HANDLER } from '../../../src/adapters/aws-lambda/handler.ts'

type Result = { statusCode: number; body: string; isBase64Encoded: boolean }

/** The generated handler, around an app answering every request with `response()`. */
async function lambda(response: () => Response) {
  const dir = mkdtempSync(join(tmpdir(), 'fyrqo-lambda-'))
  const app = join(dir, 'app.mjs')
  writeFileSync(app, 'export const handler = () => globalThis.__answer()')
  ;(globalThis as { __answer?: () => Response }).__answer = response
  writeFileSync(join(dir, 'index.mjs'), HANDLER.replace('__SERVER_ENTRY__', JSON.stringify(app)))
  const mod = (await import(join(dir, 'index.mjs'))) as {
    handler: (event: unknown, context: unknown) => Promise<Result>
  }
  const event = { rawPath: '/data', headers: { host: 'x.dev' }, requestContext: { http: {} } }
  return mod.handler(event, {})
}

test('an encoded body keeps its bytes (base64), a plain one goes as text', async () => {
  const json = JSON.stringify({ hello: 'wörld' })
  const gz = gzipSync(json)
  const encoded = await lambda(
    () =>
      new Response(gz, {
        headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' },
      }),
  )
  expect(encoded.isBase64Encoded).toBe(true)
  expect(gunzipSync(Buffer.from(encoded.body, 'base64')).toString()).toBe(json)
  const plain = await lambda(() => Response.json({ hello: 'wörld' }))
  expect(plain).toMatchObject({ isBase64Encoded: false, body: json })
  const png = await lambda(
    () =>
      new Response(new Uint8Array([137, 80, 78, 71]), { headers: { 'content-type': 'image/png' } }),
  )
  expect(png).toMatchObject({ isBase64Encoded: true, body: 'iVBORw==' })
})
