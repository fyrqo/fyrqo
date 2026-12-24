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

  const remote = ['https://cms.dev/**']
  const images = {
    sizes: [640, 960],
    domains: [],
    remotePatterns: [
      { protocol: 'https', hostname: '^cms\\.dev$', port: '', pathname: '^/[^?#]*$' },
    ],
    qualities: [70],
    formats: ['image/avif', 'image/webp'],
  }
  await build({ loader: 'vercel', widths: [960, 640, 960], quality: 70, remote })
  expect(config().images).toEqual(images)
  // A loader for single images only: their addresses are allowed, or one names the loader.
  await build({ loader: 'none', widths: [960, 640], quality: 70, remote })
  expect(config().images).toEqual(images)
  const none = { loader: 'none', widths: [640, 960], quality: 70, remote: [] }
  await build(none)
  expect(config().images).toBeUndefined()
  writeFileSync(join(outDir, 'app.js'), 'Image({ src: "/photos/a.jpg", loader: "vercel" })\n')
  await build(none)
  expect(config().images).toEqual({ ...images, remotePatterns: [] })
})

test('files served from the CDN get the header rules the function applies', async () => {
  const outDir = join(root, 'dist')
  const clientDir = join(outDir, 'client')
  mkdirSync(clientDir, { recursive: true })
  const serverEntry = join(outDir, 'server.js')
  writeFileSync(serverEntry, 'export const handler = () => new Response("ok")\n')
  await vercelAdapter().build({
    root,
    outDir,
    clientDir,
    serverEntry,
    prerendered: ['/pricing'],
    immutable: { prefix: '/assets.v2/', cacheControl: 'public, max-age=600' },
    headers: [
      { path: '/*', set: { 'X-Robots-Tag': 'noindex' } },
      {
        path: '/pricing',
        set: { 'Content-Security-Policy': "default-src 'self'" },
        remove: ['X-Old'],
      },
    ],
    log: () => {},
  })
  const { routes } = JSON.parse(
    readFileSync(join(root, '.vercel', 'output', 'config.json'), 'utf8'),
  ) as { routes: Record<string, unknown>[] }
  expect(routes).toEqual([
    {
      src: '^/assets\\.v2/.+$',
      headers: { 'Cache-Control': 'public, max-age=600' },
      continue: true,
    },
    { handle: 'filesystem' },
    { src: '^/(.*)$', dest: '/render' },
    { handle: 'hit' },
    { src: '^/.*$', headers: { 'X-Robots-Tag': 'noindex' }, continue: true },
    {
      src: '^/pricing(?:/.*)?$',
      headers: { 'Content-Security-Policy': "default-src 'self'" },
      continue: true,
    },
  ])
})

test('the function has no `import.meta` of Fyrqo: the Edge Runtime may run it as a script', async () => {
  const outDir = join(root, 'script')
  const clientDir = join(outDir, 'client')
  mkdirSync(clientDir, { recursive: true })
  const serverEntry = join(outDir, 'server.js')
  const data = JSON.stringify(Bun.resolveSync('#data', import.meta.dir))
  writeFileSync(
    serverEntry,
    `import { createData } from ${data}
const { db } = createData({ db: { driver: 'sqlite' } })
export const handler = () => Response.json(db.dialect)
`,
  )
  await vercelAdapter().build({ root, outDir, clientDir, serverEntry, log: () => {} })
  const file = join(root, '.vercel', 'output', 'functions', 'render.func', 'index.js')
  expect(readFileSync(file, 'utf8')).toContain('sqlite')
  expect(readFileSync(file, 'utf8')).not.toContain('import.meta')
})
