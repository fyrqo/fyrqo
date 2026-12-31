/** Where `fyrqo build` writes, and what is in the output folder when a build fails, is stopped or is not alone. */
import { afterAll, describe, expect, spyOn, test } from 'bun:test'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { buildApp, buildServices } from '../../src/cli/build-command.ts'
import { loadConfig } from '../../src/cli/config.ts'
import { endProcesses, runCommand, until } from '../serve/processes.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(() => {
  endProcesses()
  remove()
})

const page = (text: string, imports = ''): string =>
  `${imports}\nexport default function Home() {\n  return <p>${text}</p>\n}\n`
const write = (root: string, file: string, text: string): void =>
  writeFileSync(join(root, file), text)

/** What a build says: its lines and warnings, and the message it fails with. */
async function build(
  root: string,
  run: () => Promise<void> = async () =>
    buildApp(await loadConfig(root, 'production'), { sbom: true, version: '0.0.0' }),
): Promise<{ said: string; error: string }> {
  const spies = [spyOn(console, 'log'), spyOn(console, 'warn')]
  for (const spy of spies) spy.mockImplementation(() => {})
  let error = ''
  try {
    await run()
  } catch (e) {
    error = e instanceof Error ? e.message : String(e)
  }
  const said = spies.flatMap((spy) => spy.mock.calls.map((args) => args.join(' '))).join('\n')
  for (const spy of spies) spy.mockRestore()
  return { said, error }
}

/** Every file of a folder, by its path in it. */
const files = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => join(entry.parentPath, entry.name).slice(dir.length + 1))
    .sort()
/** The folders of builds that are left in `dir`. */
const left = (dir: string): string[] => readdirSync(dir).filter((name) => name.includes('.fyrqo-'))
const served = (root: string, dir = 'dist'): string =>
  readFileSync(join(root, dir, 'server', 'app.js'), 'utf8')

describe('a build takes the place of the last one when all of it has succeeded', () => {
  test('one that fails leaves the last good one, and says so', async () => {
    const root = create({ 'src/routes/+page.tsx': page('one'), 'public/robots.txt': 'one' })
    const first = await build(root)
    expect(first.error).toBe('')
    expect(first.said).toContain('dist/index.js')
    const before = files(join(root, 'dist'))
    expect(before).toContain('client/robots.txt')
    write(root, 'src/routes/+page.tsx', page('two', `import { gone } from '../gone.ts'\ngone()`))
    const failed = await build(root)
    expect(failed.error).toContain('gone.ts')
    expect(failed.error).toContain('dist was not changed: it still holds the last good build.')
    expect(files(join(root, 'dist'))).toEqual(before)
    expect(served(root)).toContain('one')
    // The adapter is the last step: what it needs and does not find stops the build too.
    write(root, 'src/routes/+page.tsx', page('three'))
    write(
      root,
      'fyrqo.config.ts',
      `export default { adapter: { name: 'mine', build: async (ctx) => { throw new Error('no ' + ctx.outDir + '/key') } } }`,
    )
    const adapter = await build(root)
    expect(adapter.error).toStartWith(`no ${root}/dist/key\n`)
    expect(files(join(root, 'dist'))).toEqual(before)
    expect(left(root)).toEqual([])
    // The first build of an app has nothing to keep.
    const fresh = create({ 'src/routes/+page.tsx': page('x', `import '../gone.ts'`) })
    expect((await build(fresh)).error).not.toContain('last good build')
    expect(existsSync(join(fresh, 'dist'))).toBe(false)
  }, 60_000)

  test('one over a budget of its pages leaves what the adapter writes elsewhere as it was', async () => {
    const adapter = `{ name: 'mine', build: async (ctx) => { await Bun.write(ctx.root + '/host/app.js', 'new') } }`
    const root = create({
      'fyrqo.config.ts': `export default { adapter: ${adapter}, budgets: { pageJs: 0 } }`,
      'src/routes/+page.tsx':
        'export default function Home() {\n  return <button onClick={() => {}}>Add</button>\n}\n',
      'host/app.js': 'old',
    })
    expect((await build(root)).error).toStartWith('Size budget exceeded:\n  / pageJs')
    expect(readFileSync(join(root, 'host/app.js'), 'utf8')).toBe('old')
  }, 60_000)

  test('one over the budget of the app says which pages and files have the most', async () => {
    const root = create({
      'fyrqo.config.ts': 'export default { budgets: { clientJs: 0.1 } }',
      'src/routes/+page.tsx': page('one'),
      'src/routes/edit/+page.tsx':
        'export default function Edit() {\n  return <button onClick={() => {}}>Add</button>\n}\n',
    })
    const { error } = await build(root)
    expect(error).toMatch(
      /client JS [\d.]+ KB > budget 0\.1 KB\n {4}pages with the most: \/edit [\d.]+ KB\n/,
    )
    expect(error).toMatch(/largest files: \S+\.js [\d.]+ KB/)
    expect(error).toContain('`budgets.pageJs` limits what one page can load')
  }, 60_000)

  test('one names what it could not remove of the last one', async () => {
    const root = create({ 'src/routes/+page.tsx': page('one'), 'dist/client/photos/a.txt': 'old' })
    // Nobody can take a file out of this folder, as when a container made it.
    chmodSync(join(root, 'dist/client/photos'), 0o555)
    const { said, error } = await build(root)
    expect(error).toBe('')
    expect(served(root)).toContain('one')
    const [old = ''] = left(root)
    expect(said).toContain(`Left from the last build, remove it yourself: ${join(root, old)}`)
    chmodSync(join(root, old, 'client/photos'), 0o755)
    // The next build takes it along.
    expect((await build(root)).said).not.toContain('remove it yourself')
    expect(left(root)).toEqual([])
  }, 60_000)

  test('one never takes the data with it that a server keeps there', async () => {
    const root = create({
      'fyrqo.config.ts': `export default { data: {
  dbs: { shop: { driver: 'sqlite', path: 'data/shop.db' } },
  files: { driver: 'fs', path: 'server' },
} }`,
      'src/routes/+page.tsx': page('one'),
    })
    expect((await build(root)).error).toBe('')
    // The name is one of the build's: nothing keeps the next one from it.
    expect((await build(root)).error).toBe('')
    // A server that is started in `dist` begins a new database there.
    mkdirSync(join(root, 'dist/data'))
    write(root, 'dist/data/shop.db', 'orders')
    write(root, 'src/routes/+page.tsx', page('two'))
    const { error } = await build(root)
    expect(error).toStartWith(
      '[fyrqo] dist/data/shop.db is the data of a server that was started in dist, and a build replaces all of that folder.',
    )
    expect(readFileSync(join(root, 'dist/data/shop.db'), 'utf8')).toBe('orders')
    expect(served(root)).toContain('one')
  }, 60_000)

  test('no path of the folder it was made in is said or written', async () => {
    const adapter = `{ name: 'mine', build: async (ctx) => {
      await Bun.write(ctx.root + '/start.sh', 'bun ' + ctx.finalPath(ctx.serverEntry))
      ctx.log('entry ' + ctx.serverEntry)
    } }`
    const root = create({
      'fyrqo.config.ts': `export default { sourcemap: true, adapter: ${adapter} }`,
      'src/routes/+page.tsx': page('one'),
    })
    const { said, error } = await build(root)
    expect(error).toBe('')
    expect(said).toContain(`entry ${root}/dist/server/entry.js`)
    expect(said).not.toContain('.dist.fyrqo-')
    expect(readFileSync(join(root, 'start.sh'), 'utf8')).toBe(`bun ${root}/dist/server/entry.js`)
    const dist = join(root, 'dist')
    expect(files(dist)).not.toContain('.gitignore')
    for (const file of files(dist))
      expect([file, readFileSync(join(dist, file), 'utf8').includes('.dist.fyrqo-')]).toEqual([
        file,
        false,
      ])
  }, 60_000)

  test('a linked output folder keeps its link, and the folder it names gets the build', async () => {
    const root = create({ 'src/routes/+page.tsx': page('one'), 'served/old.txt': 'old' })
    symlinkSync(join(root, 'served'), join(root, 'dist'))
    expect((await build(root)).error).toBe('')
    expect(lstatSync(join(root, 'dist')).isSymbolicLink()).toBe(true)
    expect(served(root, 'served')).toContain('one')
    expect(existsSync(join(root, 'served/old.txt'))).toBe(false)
  }, 60_000)

  test('a folder that cannot be replaced gets the new files, and loses the old ones', async () => {
    const root = create({
      'fyrqo.config.ts': `export default { outDir: 'volume/dist' }`,
      'src/routes/+page.tsx': page('one'),
      'volume/dist/client/old/old.js': 'old',
      'volume/dist/server/app.js': 'old',
      'volume/dist/index.js/file': 'a folder where the build has a file',
    })
    const folder = statSync(join(root, 'volume/dist')).ino
    // As a mounted folder: nothing in `volume` can be renamed, and nothing new can be made there.
    chmodSync(join(root, 'volume'), 0o555)
    try {
      expect(await build(root)).toMatchObject({ error: '' })
      expect(statSync(join(root, 'volume/dist')).ino).toBe(folder)
      const plain = create({ 'src/routes/+page.tsx': page('one') })
      await build(plain)
      expect(files(join(root, 'volume/dist'))).toEqual(files(join(plain, 'dist')))
      expect(served(root, 'volume/dist')).toBe(served(plain))
      expect(left(join(root, '.fyrqo'))).toEqual([])
      write(root, 'src/routes/+page.tsx', page('two', `import '../gone.ts'`))
      expect((await build(root)).error).toContain('it still holds the last good build')
      expect(served(root, 'volume/dist')).toContain('one')
    } finally {
      chmodSync(join(root, 'volume'), 0o755)
    }
  }, 60_000)

  test('two at once: one whole build is there at the end', async () => {
    const root = create({ 'src/routes/+page.tsx': page('one') })
    await build(root)
    const alone = files(join(root, 'dist'))
    const results = await Promise.all([build(root), build(root)])
    expect(results.map((r) => r.error)).toEqual(['', ''])
    expect(files(join(root, 'dist'))).toEqual(alone)
    expect(left(root)).toEqual([])
  }, 60_000)

  test('one that is stopped leaves the last good one, and one that was killed is cleared away', async () => {
    const slow = `{ name: 'slow', build: async (ctx) => {
      await Bun.write(ctx.root + '/packaging', '')
      await Bun.sleep(60_000)
    } }`
    const root = create({ 'src/routes/+page.tsx': page('one') })
    await build(root)
    const before = files(join(root, 'dist'))
    write(root, 'fyrqo.config.ts', `export default { adapter: ${slow} }`)
    const cli = join(import.meta.dir, '..', '..', 'bin', 'fyrqo.ts')
    const stopped = async (signal: 'SIGTERM' | 'SIGKILL'): Promise<void> => {
      const run = runCommand([process.execPath, cli, 'build', '--root', root])
      await until(() => existsSync(join(root, 'packaging')))
      run.signalAll(signal)
      await run.exited
      await Bun.file(join(root, 'packaging')).delete()
    }
    await stopped('SIGTERM')
    expect(files(join(root, 'dist'))).toEqual(before)
    expect(left(root)).toEqual([])
    await stopped('SIGKILL')
    expect(files(join(root, 'dist'))).toEqual(before)
    const [killed = ''] = left(root)
    expect(readFileSync(join(root, killed, '.gitignore'), 'utf8')).toBe('*\n')
    // One of a process that runs is somebody's build.
    const other = killed.replace(/-\d+-/, `-${process.ppid}-`)
    mkdirSync(join(root, other))
    write(root, 'fyrqo.config.ts', 'export default {}')
    expect((await build(root)).error).toBe('')
    expect(left(root)).toEqual([other])
  }, 60_000)
})

describe('an app that gets services', () => {
  test('loses its earlier build once each service has one of its own', async () => {
    const root = create({ 'src/routes/+page.tsx': page('one') })
    await build(root)
    write(
      root,
      'fyrqo.config.ts',
      `export default { services: { main: { entry: 'src/server.ts' }, server: { entry: 'services/server/server.ts' } } }`,
    )
    write(root, 'src/server.ts', 'export default {}')
    mkdirSync(join(root, 'services/server/routes'), { recursive: true })
    write(root, 'services/server/server.ts', 'export default {}')
    write(
      root,
      'services/server/routes/+server.ts',
      `export const GET = () => new Response('server')`,
    )
    const services = (names: string[]) =>
      build(root, () => buildServices(root, {}, names, { sbom: false, version: '0.0.0' }))
    const partly = await services(['main'])
    expect(partly.error).toBe('')
    expect(partly.said).toContain('dist still holds the app as it was built before it had services')
    expect(partly.said).toContain('(not yet: server)')
    expect(existsSync(join(root, 'dist/index.js'))).toBe(true)
    // Another machine is building one of them.
    const building = '.server.fyrqo-other-1-1a2b3c4d'
    mkdirSync(join(root, 'dist', building))
    const all = await services([])
    expect(all.error).toBe('')
    expect(all.said).toContain('dist: removed the build from before the app had services (client,')
    expect(all.said).toContain('fyrqo start main')
    expect(readdirSync(join(root, 'dist')).sort()).toEqual([building, 'main', 'server'])
    expect(existsSync(join(root, 'dist/server/service.json'))).toBe(true)
  }, 60_000)
})
