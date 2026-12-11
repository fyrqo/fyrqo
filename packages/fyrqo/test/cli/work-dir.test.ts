import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { build } from '../../src/cli/build.ts'
import { loadConfig } from '../../src/cli/config.ts'
import { isAppChange } from '../../src/cli/dev.ts'
import { cargoEnv, workerSizeWarning } from '../../src/cli/rust.ts'
import { buildApp, buildError, island, PAGE, projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

/** An app with an island and the client router: every kind of file the build writes into the work folder. */
const app = (config: string): string =>
  create({
    'fyrqo.config.ts': config,
    'src/routes/+page.tsx': PAGE,
    'src/components/Cart.tsx': island(),
  })

describe('workDir: the folder Fyrqo writes its generated files and caches to', () => {
  test('is `.fyrqo` by default, and the image cache and the generated crate are in it', async () => {
    const root = create({})
    const config = await loadConfig(root)
    expect(config.workDir).toBe(join(root, '.fyrqo'))
    expect(config.images.cacheDir).toBe(join(root, '.fyrqo', 'cache', 'images'))
    expect(config.rust.genDir).toBe(join(root, '.fyrqo', 'rust'))
  })

  test('moves as a whole; `rust.genDir` still places the crate on its own', async () => {
    const moved = await loadConfig(
      create({ 'fyrqo.config.ts': "export default { workDir: 'var/fyrqo' }" }),
    )
    expect(moved.workDir).toBe(join(moved.root, 'var', 'fyrqo'))
    expect(moved.images.cacheDir).toBe(join(moved.root, 'var', 'fyrqo', 'cache', 'images'))
    expect(moved.rust.genDir).toBe(join(moved.root, 'var', 'fyrqo', 'rust'))
    const crate = await loadConfig(
      create({
        'fyrqo.config.ts': "export default { workDir: 'var/fyrqo', rust: { genDir: 'gen' } }",
      }),
    )
    expect(crate.rust.genDir).toBe(join(crate.root, 'gen'))
  })

  test('every cargo build is told where it is, for `fyrqo::routes!()` and `bindings!()`', async () => {
    const config = await loadConfig(
      create({ 'fyrqo.config.ts': "export default { workDir: 'var/fyrqo' }" }),
    )
    expect(cargoEnv(config)).toEqual({
      CARGO_TARGET_DIR: config.rust.targetDir,
      FYRQO_WORK_DIR: join(config.root, 'var', 'fyrqo'),
    })
  })

  test('cannot be in `outDir`, which every build empties', async () => {
    const root = create({ 'fyrqo.config.ts': "export default { workDir: 'dist/work' }" })
    await expect(loadConfig(root)).rejects.toThrow('overlaps workDir "dist/work"')
  })

  test('a build writes there and nowhere else, and leaves no trace of the folder in the output', async () => {
    const root = app("export default { workDir: 'var/fyrqo', app: { navigation: 'client' } }")
    const result = await buildApp(root)
    expect(existsSync(join(root, '.fyrqo'))).toBe(false)
    expect(existsSync(join(root, 'var', 'fyrqo', 'types', 'assets.d.ts'))).toBe(true)
    expect(existsSync(join(root, 'var', 'fyrqo', 'types', 'routes.d.ts'))).toBe(true)
    // The router is built from an entry in the work folder: it sits beside the chunks, not in a copy of the path.
    const assets = readdirSync(join(result.clientDir, '_fyrqo'))
    expect(assets.some((f) => /^fyrqo-router-.+\.js$/.test(f))).toBe(true)
    expect(assets).not.toContain('var')
  }, 60_000)

  test('the default folder leaves no trace in the output either', async () => {
    const root = app("export default { app: { navigation: 'client' } }")
    const result = await buildApp(root)
    expect(existsSync(join(root, '.fyrqo', 'types', 'routes.d.ts'))).toBe(true)
    const assets = readdirSync(join(result.clientDir, '_fyrqo'))
    expect(assets.some((f) => /^fyrqo-router-.+\.js$/.test(f))).toBe(true)
    expect(assets).not.toContain('.fyrqo')
  }, 60_000)

  test('a work folder beside the sources keeps the islands built from them', async () => {
    // `src/.gen` shares its first folder with the islands: removing the router's folder must not take them.
    const root = app("export default { workDir: 'src/.gen', app: { navigation: 'client' } }")
    const result = await buildApp(root)
    const islands = readdirSync(join(result.clientDir, '_fyrqo', 'src', 'components'))
    expect(islands.some((f) => /^Cart-.+\.js$/.test(f))).toBe(true)
    expect(existsSync(join(result.clientDir, '_fyrqo', 'src', '.gen'))).toBe(false)
  }, 60_000)

  test('a work folder inside the sources, under any name, is not read as sources by the next build', async () => {
    // What `fyrqo dev` does: each generation is built into `<workDir>/dev/<pid>/<n>`.
    const root = app(
      "export default { workDir: 'src/generated-work', app: { navigation: 'client' } }",
    )
    const config = await loadConfig(root, 'dev')
    const session = join(config.workDir, 'dev', '1')
    for (const generation of ['1', '2']) {
      const result = await build(config, { dev: true, outDir: join(session, generation), env: {} })
      expect(existsSync(result.serverEntry)).toBe(true)
    }
    // A production build after them finds the same generated files, and passes too.
    await buildApp(root)
    // Plain JavaScript beside the work folder is still refused, and so is a folder that only shares its name.
    const other = create({
      'fyrqo.config.ts': "export default { workDir: 'src/generated-work' }",
      'src/routes/+page.tsx': PAGE,
      'src/components/Cart.tsx': island(),
      'src/lib/generated-work/old.js': '',
      'src/generated-work-2/old.js': '',
    })
    const message = await buildError(other)
    expect(message).toContain('src/lib/generated-work/old.js: plain JavaScript is not supported')
    expect(message).toContain('src/generated-work-2/old.js: plain JavaScript is not supported')
  }, 120_000)

  test("the dev watcher takes a change in the work folder for Fyrqo's own, not the app's", () => {
    const src = join('/app', 'src')
    const work = join(src, 'generated-work')
    // As `fs.watch` names files: relative to the watched folder.
    expect(isAppChange(work, src, join('routes', '+page.tsx'))).toBe(true)
    expect(
      isAppChange(work, src, join('generated-work', 'dev', '7', '1', 'server', 'app.js')),
    ).toBe(false)
    expect(isAppChange(work, src, 'generated-work')).toBe(false)
    // A folder that only starts with the same name is the app's, and so is an unnamed change.
    expect(isAppChange(work, src, join('generated-work-2', 'a.ts'))).toBe(true)
    expect(isAppChange(work, src, null)).toBe(true)
    // The default work folder is beside the sources: nothing under them is in it.
    expect(isAppChange(join('/app', '.fyrqo'), src, join('lib', 'a.ts'))).toBe(true)
  })
})

test('a Rust Worker over the size limit gets a warning; `maxGzip` on the adapter moves the limit', () => {
  const MIB = 1024 * 1024
  expect(workerSizeWarning(3 * MIB)).toBeUndefined()
  expect(workerSizeWarning(3 * MIB + 1)).toContain("over Cloudflare's 3 MiB free-plan Worker limit")
  expect(workerSizeWarning(3.5 * MIB)).toContain('3.5 MiB gzip')
  // A paid plan: no warning under its limit, and its own number over it.
  expect(workerSizeWarning(5 * MIB, 10 * MIB)).toBeUndefined()
  expect(workerSizeWarning(11 * MIB, 10 * MIB)).toBe(
    "rust: warning: 11 MiB gzip is over the adapter's `maxGzip` (10 MiB)",
  )
})
