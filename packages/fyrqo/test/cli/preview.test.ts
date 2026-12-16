import { afterAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '#serve'
import { hostCompression } from '../../src/cli/preview.ts'

const dir = mkdtempSync(join(tmpdir(), 'fyrqo-preview-'))
writeFileSync(join(dir, 'styles.css'), `.a{color:red}${'.b{color:blue}'.repeat(200)}`)
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('the static preview serves files as a static host does', () => {
  test('compressed, whatever `server.compression` (the setting of `fyrqo serve`) is by default', async () => {
    const s = createServer(() => new Response('', { status: 404 }), {
      compression: hostCompression(false),
      static: { dir },
    })
    const res = await s.fetch(
      new Request('http://x/styles.css', { headers: { 'accept-encoding': 'gzip, br' } }),
    )
    expect(res.headers.get('content-encoding')).toBe('br')
  })
  test("the app's own settings are kept", () => {
    expect(hostCompression(undefined)).toBe(true)
    expect(hostCompression({ enabled: false })).toEqual({ enabled: false })
    expect(hostCompression({ minBytes: 2048 })).toEqual({ minBytes: 2048 })
  })
})
