/**
 * `fyrqo dev` on a scratch app: static files survive build errors, pages show the error, and
 * fixing the file brings everything back.
 */
import { afterAll, expect, test } from 'bun:test'
import { cpSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = join(import.meta.dir, '..')
const app = mkdtempSync(join(tmpdir(), 'fyrqo-dev-'))
cpSync(join(root, 'packages', 'create-fyrqo', 'template'), app, { recursive: true })
writeFileSync(join(app, 'package.json'), '{"type":"module","private":true}')
// The workspace's packages, as if installed.
symlinkSync(join(root, 'examples', 'basic', 'node_modules'), join(app, 'node_modules'), 'dir')
const port = 4996
const origin = `http://localhost:${port}`
const proc = Bun.spawn(
  ['bun', join(root, 'packages', 'cli', 'bin', 'fyrqo.ts'), 'dev', '--port', String(port)],
  {
    cwd: app,
    stdout: 'ignore',
    stderr: 'ignore',
  },
)
afterAll(() => {
  proc.kill()
  rmSync(app, { recursive: true, force: true })
})

const page = () => fetch(`${origin}/`, { headers: { accept: 'text/html' } })
async function until(check: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (await check().catch(() => false)) return
    await Bun.sleep(100)
  }
  throw new Error('timed out')
}

test('favicon and static files keep loading through a build error', async () => {
  await until(async () => (await page()).status === 200)
  const icon = async () => {
    const r = await fetch(`${origin}/favicon.svg`)
    return [r.status, r.headers.get('content-type')]
  }
  expect(await icon()).toEqual([200, 'image/svg+xml'])

  const file = join(app, 'src', 'routes', '+page.tsx')
  const good = await Bun.file(file).text()
  writeFileSync(file, `${good}\nexport const broken = (`)
  await until(async () => (await page()).status === 500)
  const html = await (await page()).text()
  expect(html).toContain('Build error')
  expect(html).toContain('<link rel="icon" href="/favicon.svg"')
  expect(await icon()).toEqual([200, 'image/svg+xml'])
  const missing = await fetch(`${origin}/nope.js`)
  expect(missing.status).toBe(500)
  expect(missing.headers.get('content-type')).not.toContain('text/html')

  writeFileSync(file, good)
  await until(async () => (await page()).status === 200)
  expect(await icon()).toEqual([200, 'image/svg+xml'])
}, 60_000)
