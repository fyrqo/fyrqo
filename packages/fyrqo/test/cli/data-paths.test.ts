import { afterAll, expect, test } from 'bun:test'
import { cpSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadConfig } from '../../src/cli/config.ts'
import { loadApp } from '../../src/cli/testing/app.ts'
import { buildApp, linkFyrqo, projects } from './fixtures/app.ts'
import { devServer } from './fixtures/dev.ts'

const { create, remove } = projects()
afterAll(remove)

const app = (): string =>
  linkFyrqo(
    create({
      'fyrqo.config.ts': `export default { data: {
  kv: { driver: 'sqlite' },
  db: { driver: 'sqlite', path: 'data/app.db' },
  kvs: { seen: { driver: 'sqlite', path: './seen.db' } },
  files: { driver: 'fs' },
} }`,
      'src/routes/save/+server.ts': `import type { RequestContext } from 'fyrqo'
export const GET = async ({ kv, db, kvs, files }: RequestContext) => {
  await kv.set('a', 1)
  await db.run('CREATE TABLE IF NOT EXISTS note (text TEXT)')
  await kvs.seen.set('a', 1)
  await files.put('a.txt', 'text')
  return new Response('saved')
}`,
    }),
  )
const DATA = ['.data/files/a.txt', 'data/app.db', 'seen.db']
const dataIn = (dir: string): string[] =>
  readdirSync(dir, { recursive: true })
    .map((file) => String(file).split('\\').join('/'))
    .filter((file) => /^[^/]*\.db$|^data\/.*\.db$|^\.data\/.*\.txt$/.test(file))
    .sort()

test('a built server keeps its data in the folder it is started in, wherever it was built', async () => {
  const root = app()
  await buildApp(root)
  const moved = join(create({}), 'app')
  cpSync(join(root, 'dist'), moved, { recursive: true })
  const run = `const { handler } = await import('./server/entry.js')
console.log(await (await handler(new Request('http://localhost/save'))).text())`
  const server = Bun.spawn([process.execPath, '-e', run], { cwd: moved, stderr: 'inherit' })
  expect(await new Response(server.stdout).text()).toBe('saved\n')
  expect([dataIn(moved), dataIn(root)]).toEqual([DATA, []])
  // What the Rust server reads.
  expect(JSON.parse(readFileSync(join(moved, 'server/options.json'), 'utf8')).data).toEqual({
    kv: { driver: 'sqlite' },
    db: { driver: 'sqlite', path: 'data/app.db' },
    files: { driver: 'fs', path: '.data/files' },
    kvs: { seen: { driver: 'sqlite', path: './seen.db' } },
  })
}, 30_000)

test("the dev server keeps it in the app's folder, wherever it is started", async () => {
  const root = app()
  const dev = await devServer(root)
  try {
    expect(await (await dev.get('/save')).text()).toBe('saved')
  } finally {
    await dev.stop()
  }
  expect(dataIn(root)).toEqual(DATA)
}, 30_000)

test("an app under test keeps it in the app's folder, wherever the tests are started", async () => {
  const root = app()
  await using loaded = await loadApp(root, { dev: false })
  expect(await (await loaded(new Request('http://localhost/save'))).text()).toBe('saved')
  expect(dataIn(root)).toEqual(DATA)
}, 30_000)

test('an outDir with the data in it is refused', async () => {
  const root = create({
    'fyrqo.config.ts': `export default { outDir: 'data', data: { db: { driver: 'sqlite', path: 'data/app.db' } } }`,
    'data/app.db': '',
  })
  await expect(loadConfig(root)).rejects.toThrow('the data in "data/app.db"')
})
