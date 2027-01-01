/**
 * The guide's samples that create a client of another service, run as they are written there: a lost connection must
 * not end the server. The client's package is a stand-in here, with the event emitter that such clients are.
 */
import { afterAll, describe, expect, spyOn, test } from 'bun:test'
import type { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const guide = join(import.meta.dir, '..', 'docs', 'guide')
const project = mkdtempSync(join(tmpdir(), 'fyrqo-samples-'))
afterAll(() => rmSync(project, { recursive: true, force: true }), 60_000)

/** `redis` (node-redis), as far as the samples use it before the first request. */
const REDIS = `import { EventEmitter } from 'node:events'
export const clients = []
class Client extends EventEmitter {
  constructor() { super(); clients.push(this) }
  duplicate() { return new Client() }
  async connect() { return this }
}
export const createClient = () => new Client()
`

/** The TypeScript samples of a page with the file each one is, from its title or its first line. */
function samples(page: string): { file: string; code: string }[] {
  const text = readFileSync(join(guide, page), 'utf8')
  return [...text.matchAll(/^```ts(?: title="([^"]+)")?\n([\s\S]*?)^```/gm)].map(
    ([, title, code = '']) => ({ file: title ?? code.match(/^\/\/ (\S+\.ts)\b/)?.[1] ?? '', code }),
  )
}

function write(file: string, text: string): void {
  mkdirSync(dirname(join(project, file)), { recursive: true })
  writeFileSync(join(project, file), text)
}

write(
  'node_modules/redis/package.json',
  '{ "name": "redis", "type": "module", "main": "index.js" }',
)
write('node_modules/redis/index.js', REDIS)

const pages = readdirSync(guide).filter((page) =>
  samples(page).some((s) => s.code.includes("from 'redis'")),
)

test('the guide has pages with a Redis sample', () => {
  const known = ['rendering.md', 'sessions.md', 'state-management.md']
  expect(pages).toEqual(expect.arrayContaining(known))
})

describe.each(pages)('%s', (page) => {
  const all = samples(page)
  const own = all.filter((s) => s.code.includes("from 'redis'"))
  test.each(own.map((s) => s.file))('%s goes on when its connections are lost', async (file) => {
    const folder = page.replace('.md', '')
    // The page's other files, and the built server's, which `server.ts` imports.
    for (const s of all) if (s.file) write(join(folder, s.file), s.code)
    write(join(folder, 'dist/server/app.js'), 'export const createApp = (...given) => given')
    write(join(folder, 'dist/server/entry.js'), 'export const manifest = {}, options = {}')
    write(join(folder, 'dist/server/seed.js'), 'export const seed = {}')
    const redis: { clients: EventEmitter[] } = await import(
      join(project, 'node_modules/redis/index.js')
    )
    const before = redis.clients.length
    write(join(folder, file), own.find((s) => s.file === file)?.code ?? '')
    const sample: { drivers?: { pubsub?: (o: { env: object }) => unknown } } = await import(
      join(project, folder, file)
    )
    sample.drivers?.pubsub?.({ env: { REDIS_URL: 'redis://localhost' } })
    const clients = redis.clients.slice(before)
    expect(clients.length).toBeGreaterThan(0)
    const said = spyOn(console, 'error').mockImplementation(() => {})
    try {
      // Without a listener, `emit` throws, and in a server nobody catches that.
      for (const c of clients) c.emit('error', new Error('Socket closed'))
      expect(said).toHaveBeenCalledTimes(clients.length)
    } finally {
      said.mockRestore()
    }
  })
})
