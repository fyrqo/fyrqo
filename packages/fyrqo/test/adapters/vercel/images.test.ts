import { afterAll, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vercelAdapter } from '../../../src/adapters/vercel/index.ts'

const root = mkdtempSync(join(tmpdir(), 'fyrqo-vercel-images-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

test("images.loader 'vercel' configures Vercel's image optimization", async () => {
  const outDir = join(root, 'dist')
  const clientDir = join(outDir, 'client')
  mkdirSync(clientDir, { recursive: true })
  const serverEntry = join(outDir, 'server.js')
  writeFileSync(serverEntry, 'export const handler = () => new Response("ok")\n')
  const build = (images: { loader: string; widths: number[]; quality: number; remote: string[] }) =>
    vercelAdapter().build({ root, outDir, clientDir, serverEntry, images, log: () => {} })
  const config = () =>
    JSON.parse(readFileSync(join(root, '.vercel', 'output', 'config.json'), 'utf8')) as {
      images?: unknown
    }

  await build({
    loader: 'vercel',
    widths: [960, 640, 960],
    quality: 70,
    remote: ['https://cms.dev/**'],
  })
  expect(config().images).toEqual({
    sizes: [640, 960],
    domains: [],
    remotePatterns: [{ protocol: 'https', hostname: 'cms.dev', pathname: '/**' }],
    qualities: [70],
    formats: ['image/avif', 'image/webp'],
  })
  await build({ loader: 'none', widths: [640], quality: 75, remote: [] })
  expect(config().images).toBeUndefined()
})
