import { afterAll, expect, test } from 'bun:test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BuildMetafile } from 'bun'
import { build } from '../../src/cli/build.ts'
import { loadConfig } from '../../src/cli/config.ts'
import { DevPackages, nativeEntries } from '../../src/cli/dev-packages.ts'
import { DevTransforms } from '../../src/compiler/dev-transforms.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

test('a dependency cycle that reaches CSS, JSX or linked source stays in the dev graph', () => {
  const module = (...paths: string[]): BuildMetafile['inputs'][string] => ({
    bytes: 1,
    imports: paths.map((path) => ({ path, kind: 'import-statement' })),
  })
  const a = 'node_modules/pkg/a.js'
  const b = 'node_modules/pkg/b.js'
  for (const input of [
    'node_modules/pkg/ui.css',
    'node_modules/pkg/page.tsx',
    '../linked/index.js',
    'node_modules/pkg/image.png',
  ]) {
    expect(
      nativeEntries({
        'app.tsx': module(a),
        [a]: module(b),
        [b]: module(a, input),
        [input]: module(),
      }).size,
    ).toBe(0)
  }
})

test('an installed module that requires a name it puts together stays out of the dev graph', async () => {
  const root = create({
    'app.js': "import { load } from 'pkg'\nconsole.log(load)",
    'node_modules/pkg/package.json': '{"main":"index.js"}',
    'node_modules/pkg/index.js': "exports.load = (name) => require('driver-' + name)",
  })
  const { metafile } = await Bun.build({ entrypoints: [join(root, 'app.js')], metafile: true })
  expect([...nativeEntries(metafile?.inputs ?? {})]).toEqual([
    join(root, 'node_modules/pkg/index.js'),
  ])
})

test('development retains installed JS across edits while imported CSS, public files and app code stay live', async () => {
  const root = create({
    'node_modules/stable/package.json': '{"type":"module","main":"index.js"}',
    'node_modules/stable/index.js': 'export const instance = {}',
    'node_modules/styled/package.json': '{"type":"module","main":"index.js"}',
    'node_modules/styled/index.js': "import './theme.css'; export const label = 'styled'",
    'node_modules/styled/theme.css': 'p { color: tomato }',
    'public/icon.svg': '<svg/>',
    'src/routes/+page.tsx': '',
  })
  const packages = new DevPackages()
  const transforms = new DevTransforms()
  const config = await loadConfig(root, 'dev')
  const pass = async (edit: string, stable = 'stable') => {
    writeFileSync(
      join(root, 'src/routes/+page.tsx'),
      `
      import { instance } from '${stable}'
      import { label } from 'styled'
      export const loader = () => instance
      export default function Page() { return <p>{label} ${edit}</p> }
    `,
    )
    const outDir = join(config.workDir, edit)
    const result = await build(config, { dev: true, packages, transforms, outDir, env: {} })
    expect(result.devStyles?.manifest.css).toMatchObject({
      inline: expect.stringContaining('tomato'),
    })
    expect(await Bun.file(join(result.clientDir, 'icon.svg')).exists()).toBe(false)
    const entry = join(outDir, 'server', 'app.js')
    expect(readFileSync(entry, 'utf8')).toContain(edit)
    const mod: { routes: { page: { loader: () => unknown } }[] } = await import(entry)
    return mod.routes[0]?.page.loader()
  }
  const first = await pass('first')
  expect(first).toEqual({})
  expect(await pass('second')).toBe(first)
  // The same module by another name is the same instance.
  expect(await pass('third', 'stable/index.js')).toBe(first)
  const production = await build(await loadConfig(root, 'production'), { env: {} })
  expect(await Bun.file(join(production.clientDir, 'icon.svg')).exists()).toBe(true)
  expect(await Bun.file(join(config.outDir, 'server', 'app.js')).text()).not.toContain(root)
})

test('a cached browser transform cannot bypass private reads or a changed secret scan', async () => {
  const component = 'src/Card.tsx'
  const root = create({
    'fyrqo.config.ts': 'export default {env:{server:{PRIVATE_KEY:{}}}}',
    'src/routes/+page.tsx':
      "import { Card } from '../Card'; export default function Home(){return <Card/>}",
    [component]:
      'export function Card(){return <button onClick={()=>{}}>{process.env.PRIVATE_KEY}</button>}',
  })
  const transforms = new DevTransforms()
  const config = await loadConfig(root, 'dev')
  const pass = (PRIVATE_KEY: string) =>
    build(config, { dev: true, transforms, env: { PRIVATE_KEY } })
  const value = 'sample-secret-abcdef012345'
  for (let i = 0; i < 2; i++)
    await expect(pass(value)).rejects.toThrow('reads process.env.PRIVATE_KEY')
  writeFileSync(
    join(root, component),
    `export function Card(){return <button onClick={()=>{}}>${value}</button>}`,
  )
  await pass('different-abcdef012345')
  await expect(pass(value)).rejects.toThrow('The value of PRIVATE_KEY')
  writeFileSync(join(root, component), 'export function Card(){return <p>Fixed</p>}')
  expect((await pass(value)).devStyles?.manifest.islands).toEqual({})
})
