import { afterAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '#serve'
import { loadConfig } from '../../src/cli/config.ts'
import { hostCompression } from '../../src/cli/preview.ts'

const dir = mkdtempSync(join(tmpdir(), 'fyrqo-preview-'))
writeFileSync(join(dir, 'styles.css'), `.a{color:red}${'.b{color:blue}'.repeat(200)}`)
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('the static preview serves files as a static host does', () => {
  /** The `content-encoding` of a stylesheet the static preview serves when `server.compression` is `set`. */
  const encoding = async (root: string): Promise<string | null> => {
    const config = await loadConfig(root, 'preview')
    const s = createServer(() => new Response('', { status: 404 }), {
      compression: hostCompression(config.server.compression),
      static: { dir },
    })
    const res = await s.fetch(
      new Request('http://x/styles.css', { headers: { 'accept-encoding': 'gzip, br' } }),
    )
    return res.headers.get('content-encoding')
  }
  /** A project whose config sets `server` to `server`. */
  const project = (server: string): string => {
    const root = mkdtempSync(join(tmpdir(), 'fyrqo-preview-app-'))
    roots.push(root)
    writeFileSync(join(root, 'fyrqo.config.ts'), `export default { server: ${server} }\n`)
    return root
  }
  const roots: string[] = []
  afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true })
  })
  test('compressed when `server.compression` (the setting of `fyrqo serve`) is not set', async () => {
    expect(await encoding(project('{}'))).toBe('br')
  })
  test('not compressed when the app sets `server.compression: false`', async () => {
    expect(await encoding(project('{ compression: false }'))).toBeNull()
  })
  test("the app's own settings are kept", () => {
    expect(hostCompression(undefined)).toBe(true)
    expect(hostCompression(false)).toBe(false)
    expect(hostCompression({ enabled: false })).toEqual({ enabled: false })
    expect(hostCompression({ minBytes: 2048 })).toEqual({ minBytes: 2048 })
  })
})
