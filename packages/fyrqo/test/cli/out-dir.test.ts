import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { build } from '../../src/cli/build.ts'
import { loadConfig } from '../../src/cli/config.ts'
import { projects } from './fixtures/app.ts'

const PAGE = 'export default function Home() {\n  return <p>home</p>\n}\n'

const { create, remove } = projects()
afterAll(remove)

const CRATE = '[package]\nname = "api"\nversion = "0.1.0"\n'
const config = (options: object): Record<string, string> => ({
  'fyrqo.config.ts': `export default ${JSON.stringify(options)}`,
})

describe('outDir is emptied by every build, so it is judged by where it really is', () => {
  test('a symlinked parent that leads into the sources is refused', async () => {
    const root = create({ ...config({ outDir: 'build/web' }), 'src/routes/+page.tsx': PAGE })
    // `build` is the sources under another name: `build/web` is `src/web`.
    symlinkSync(join(root, 'src'), join(root, 'build'))
    await expect(loadConfig(root)).rejects.toThrow('outDir "build/web" overlaps srcDir "src"')
  })

  test('a symlink to a folder above the project is refused', async () => {
    const root = create({ 'app/fyrqo.config.ts': `export default { outDir: 'up' }` })
    symlinkSync(root, join(root, 'app', 'up'))
    await expect(loadConfig(join(root, 'app'))).rejects.toThrow(
      'outDir "up" is the project folder or contains it',
    )
  })

  test('sources that are a symlink are protected where they really are', async () => {
    const root = create({ ...config({ outDir: 'shared' }), 'shared/routes/+page.tsx': PAGE })
    symlinkSync(join(root, 'shared'), join(root, 'src'))
    await expect(loadConfig(root)).rejects.toThrow('outDir "shared" overlaps srcDir "src"')
  })

  test('a folder of its own through a symlink is accepted', async () => {
    const root = create(config({ outDir: 'out/web' }))
    mkdirSync(join(root, 'elsewhere'))
    symlinkSync(join(root, 'elsewhere'), join(root, 'out'))
    expect((await loadConfig(root)).outDir).toBe(join(root, 'out/web'))
  })
})

describe('outDir cannot hold what the build reads', () => {
  test('the Rust crate, by its default name or a configured one', async () => {
    const byDefault = create({ ...config({ outDir: 'server' }), 'server/Cargo.toml': CRATE })
    await expect(loadConfig(byDefault)).rejects.toThrow(
      'outDir "server" contains the Rust crate "server"',
    )
    const configured = create({
      ...config({ outDir: 'native', backend: { crate: 'native/api' } }),
      'native/api/Cargo.toml': CRATE,
    })
    await expect(loadConfig(configured)).rejects.toThrow(
      'outDir "native" contains the Rust crate "native/api"',
    )
    // A workspace member is one of the app's crates too.
    const member = create({
      ...config({ outDir: 'crates' }),
      'Cargo.toml': '[workspace]\nmembers = ["crates/api"]\n',
      'crates/api/Cargo.toml': CRATE,
    })
    await expect(loadConfig(member)).rejects.toThrow(
      'outDir "crates" contains the Rust crate "crates/api"',
    )
    // No crate there: `server` is an output folder like any other.
    const none = create(config({ outDir: 'server' }))
    expect((await loadConfig(none)).outDir).toBe(join(none, 'server'))
  })

  test('node_modules, and folders of the sources configured outside srcDir', async () => {
    const modules = create({ ...config({ outDir: 'node_modules' }), 'node_modules/a/index.js': '' })
    await expect(loadConfig(modules)).rejects.toThrow('outDir "node_modules" contains node_modules')
    // A folder inside node_modules takes nothing with it.
    const cache = create(config({ outDir: 'node_modules/.cache/site' }))
    expect((await loadConfig(cache)).outDir).toBe(join(cache, 'node_modules/.cache/site'))
    const serverOnly = create({
      ...config({ outDir: 'lib', serverOnly: { dirs: ['lib/secrets'] } }),
      'lib/secrets/keys.ts': '',
    })
    await expect(loadConfig(serverOnly)).rejects.toThrow(
      'outDir "lib" contains serverOnly.dirs "lib/secrets"',
    )
  })

  test('the routes folder, when it is a symlink out of the sources', async () => {
    const root = create({ ...config({ outDir: 'pages' }), 'pages/+page.tsx': PAGE })
    mkdirSync(join(root, 'src'))
    symlinkSync(join(root, 'pages'), join(root, 'src', 'routes'))
    await expect(loadConfig(root)).rejects.toThrow('outDir "pages" contains routesDir "src/routes"')
  })
})

describe('the build checks again before it deletes', () => {
  test('a symlink made after the config was read does not take the sources', async () => {
    const root = create({ ...config({ outDir: 'build/web' }), 'src/routes/+page.tsx': PAGE })
    const loaded = await loadConfig(root)
    mkdirSync(join(root, 'src', 'web'))
    symlinkSync(join(root, 'src'), join(root, 'build'))
    await expect(build(loaded, { env: {} })).rejects.toThrow('overlaps srcDir "src"')
    expect(existsSync(join(root, 'src', 'routes', '+page.tsx'))).toBe(true)
  })

  test('an output folder given to the build directly is checked as well', async () => {
    const root = create({
      ...config({}),
      'src/routes/+page.tsx': PAGE,
      'server/Cargo.toml': CRATE,
    })
    const loaded = await loadConfig(root)
    await expect(build(loaded, { env: {}, outDir: join(root, 'server') })).rejects.toThrow(
      'contains the Rust crate "server"',
    )
    expect(existsSync(join(root, 'server', 'Cargo.toml'))).toBe(true)
    await expect(build(loaded, { env: {}, outDir: join(root, 'src') })).rejects.toThrow(
      'overlaps srcDir "src"',
    )
    expect(existsSync(join(root, 'src', 'routes', '+page.tsx'))).toBe(true)
  })

  test('a caller’s folder inside the work folder is its own; the work folder itself is not', async () => {
    const root = create({ ...config({}), 'src/routes/+page.tsx': PAGE })
    const loaded = await loadConfig(root)
    // What the repository's own tools do: a production build into a folder of theirs under `.fyrqo`.
    const outDir = join(root, '.fyrqo', 'adapter-test')
    const result = await build({ ...loaded, outDir }, { env: {} })
    expect(existsSync(result.serverEntry)).toBe(true)
    // The generated types the build wrote first are still there.
    expect(existsSync(join(root, '.fyrqo', 'types', 'routes.d.ts'))).toBe(true)
    await expect(build({ ...loaded, outDir: join(root, '.fyrqo') }, { env: {} })).rejects.toThrow(
      'overlaps workDir ".fyrqo"',
    )
    // The config file's own `outDir` stays out of it: that folder is Fyrqo's.
    const inside = create({ ...config({ outDir: '.fyrqo/out' }), 'src/routes/+page.tsx': PAGE })
    await expect(loadConfig(inside)).rejects.toThrow('overlaps workDir ".fyrqo"')
  })
})
