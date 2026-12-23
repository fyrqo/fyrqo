import { afterEach, expect, test } from 'bun:test'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs, scaffold, setup } from '../src/index.ts'
import { projectOptions } from '../src/options.ts'
import { libraries } from '../src/parts.ts'
import { preset, template } from '../src/templates.ts'
import { ADAPTERS, EXTRAS, SCHEMAS } from '../src/versions.ts'

const roots: string[] = []
function temp() {
  const root = mkdtempSync(join(tmpdir(), 'starter-'))
  roots.push(root)
  return root
}
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})
function parse(...args: string[]) {
  const result = parseArgs(args)
  if (typeof result === 'string') throw new Error(result)
  return projectOptions(result)
}

test('only expose supported combinations and reject ambiguous input', () => {
  const defaults = parse()
  expect(defaults).toMatchObject({
    kind: 'app-api',
    layout: 'single',
    schema: 'fyrqo',
    types: 'contracts',
    apiDir: 'api',
    extras: [],
  })
  expect(parse('--layout', 'services').apiDir).toBe('')
  expect(parse('--types', 'none').schema).toBe('none')
  expect(parse('--schema', 'none').types).toBe('none')
  expect(parse('--with', EXTRAS.join(',')).extras).toEqual([...EXTRAS])
  for (const host of ADAPTERS)
    expect(
      parse('--adapter', host, ...(host === 'rust' ? ['--backend', 'rust'] : [])).adapter,
    ).toBe(host)
  for (const args of [
    '--kind bad',
    '--schema nope',
    '--types nope',
    '--layout nope',
    '--kind api --adapter static',
    '--kind app --api-dir v1',
    '--kind static --schema fyrqo',
    '--kind static --with sessions',
    '--kind static --with channel',
    '--kind app --layout services',
    '--kind app --with api-docs',
    '--kind api --with prismora',
    '--kind api --with pwa',
    '--adapter aws-lambda --with channel',
    '--types routes --schema none',
    '--types none --schema typebox',
    '--adapter rust --backend ts',
    '--with bad',
    '--with i18n,i18n',
    '--api-dir ../escape',
    '--api-dir /absolute',
    '--api-dir api//v2',
    '--api-dir "bad"',
    '--adapter deno --backend rust',
    '--template ./dir --layout single',
  ])
    expect(typeof parseArgs(args.split(' ')), args).toBe('string')
})

test('each schema choice produces only the requested parts and a matching dependency list', () => {
  for (const schema of SCHEMAS) {
    const dir = temp()
    const options = parse('--kind', 'api', '--api-dir', 'rpc/v2', '--schema', schema)
    scaffold(options, dir, '1.0.0')
    const has = (path: string) => existsSync(join(dir, path))
    expect(has('src/routes/rpc/v2/hello/+server.ts')).toBe(true)
    expect(has('src/contracts/rpc/v2/hello/contract.ts')).toBe(schema !== 'none')
    for (const file of [
      'src/routes/+page.tsx',
      'src/components/Counter.tsx',
      'src/app.css',
      'public/favicon.svg',
    ])
      expect(has(file)).toBe(false)
    const manifest = readFileSync(join(dir, 'package.json'), 'utf8')
    for (const lib of ['zod', 'arktype', '@sinclair/typebox', 'valibot', '@prismora/elements'])
      expect(manifest.includes(`"${lib}"`)).toBe(lib.split('/').at(-1) === schema)
  }
})

test('saved answers are data, flags take precedence, and templates are relative to the preset', () => {
  const file = join(temp(), 'preset.json')
  const use = (value: unknown, extra: string[] = []) => {
    writeFileSync(file, JSON.stringify(value))
    return preset(['--preset', file, ...extra])
  }
  const flags = use(
    {
      kind: 'api',
      with: ['api-docs'],
      apiDir: 'v2',
      schema: 'arktype',
      install: false,
      git: false,
    },
    ['--schema', 'valibot'],
  )
  expect(flags).toContain('--no-install')
  expect(flags).toContain('--no-git')
  expect(parse(...flags)).toMatchObject({
    kind: 'api',
    apiDir: 'v2',
    schema: 'valibot',
    extras: ['api-docs'],
  })
  expect(parse(...use({ template: './local' })).template).toBe(join(file, '../local'))
  for (const invalid of [
    { root: 'bad' },
    { name: 'bad' },
    { preset: file },
    { schema: 5 },
    { with: [1] },
    { git: 'yes' },
    [],
  ])
    expect(() => use(invalid)).toThrow()
})

test('init with a shared template never installs or copies credentials, generated files or links', async () => {
  const source = temp()
  const root = temp()
  const config = `export default {create:{templates:{company:${JSON.stringify(source)}}}}`
  writeFileSync(join(root, 'fyrqo.config.ts'), config)
  const skipped = ['.env', '.env.local', '.npmrc', '.netrc', '.git-credentials', '.dev.vars']
  for (const name of ['.env.example', ...skipped]) writeFileSync(join(source, name), 'example')
  for (const name of ['node_modules', '.git', 'dist', 'target', '.fyrqo']) {
    mkdirSync(join(source, name))
    writeFileSync(join(source, name, 'skip'), 'example')
  }
  writeFileSync(
    join(source, 'package.json'),
    JSON.stringify({ scripts: { postinstall: 'touch ran' } }),
  )
  await setup(['--yes', '--template', 'company'], root)
  expect(readFileSync(join(root, 'fyrqo.config.ts'), 'utf8')).toBe(config)
  expect(readFileSync(join(root, '.env.example'), 'utf8')).toBe('example')
  for (const name of [...skipped, 'node_modules', '.git', 'dist', 'target', '.fyrqo', 'ran'])
    expect(existsSync(join(root, name))).toBe(false)
  symlinkSync(root, join(source, 'hidden'), 'dir')
  await expect(setup(['--yes', '--template', source], temp())).rejects.toThrow('symbolic link')
  await expect(setup(['--yes'], join(source, 'hidden'))).rejects.toThrow('symbolic link')
  expect(() => template(source, join(source, 'target'))).toThrow('cannot contain')
  expect(() => template('https://user@example.com/project', temp())).toThrow('credential-free')
})

test('route list choices are reflected in the example and the generated test', () => {
  for (const [args, hidden] of [
    [['--exclude', '/api'], true],
    [['--include', '/api/**'], false],
    [['--include', '/*/hello', '--exclude', '/apiary'], false],
    [['--include', '/apiary'], true],
  ] as const) {
    const root = temp()
    scaffold(parse(...args), root, '1.0.0')
    expect(readFileSync(join(root, 'test/hello.test.ts'), 'utf8').includes('toBe(404)')).toBe(
      hidden,
    )
    expect(existsSync(join(root, 'src/routes/example/+page.tsx'))).toBe(!hidden)
  }
})

test('a starter with `pwa` has the icon that browsers ask for before they offer to install it', () => {
  for (const pwa of [true, false]) {
    const root = temp()
    scaffold(parse('--kind', 'static', ...(pwa ? ['--with', 'pwa'] : [])), root, '1.0.0')
    const config = readFileSync(join(root, 'fyrqo.config.ts'), 'utf8')
    const icon = /icon: '([^']+)'/.exec(config)?.[1]
    expect(icon !== undefined && existsSync(join(root, icon))).toBe(pwa)
    expect(config.includes('pwa: {}')).toBe(pwa)
    // An SVG is drawn by a tool of the app's own.
    const { devDependencies } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
    expect('@resvg/resvg-wasm' in devDependencies).toBe(pwa)
  }
})

test('a starter with `prismora` allows the policies its elements make, next to any other plugin', () => {
  for (const [extras, plugins] of [
    ['prismora', ''],
    ['prismora,sessions,api-docs', 'openapi(),\n    apiDocs(),\n    sessions(),'],
    ['sessions', undefined],
  ] as const) {
    const root = temp()
    scaffold(parse('--with', extras), root, '1.0.0')
    const config = readFileSync(join(root, 'fyrqo.config.ts'), 'utf8')
    expect(() => new Bun.Transpiler({ loader: 'ts' }).transformSync(config)).not.toThrow()
    expect(config.includes("csp: { 'trusted-types': ['fyrqo', 'lit-html', 'prismora'] },")).toBe(
      plugins !== undefined,
    )
    if (plugins) expect(config).toContain(plugins)
    else if (plugins === undefined)
      expect(config).toContain("plugins: [securityHeaders({ preset: 'strict' }), sessions()],")
  }
})

test('theme selection keeps the layout and focus indicator with no component scripts', () => {
  for (const themed of [true, false]) {
    const root = temp()
    scaffold(parse(...(themed ? ['--with', 'prismora'] : [])), root, '1.0.0')
    const css = readFileSync(join(root, 'src/app.css'), 'utf8')
    expect(css).toContain('max-inline-size')
    expect(css).toContain('button:focus-visible')
    expect(css.includes('--pm-color-accent-on-solid')).toBe(themed)
    expect(css.includes('#ff6a00')).toBe(!themed)
    expect(css.includes('@import')).toBe(themed)
    // Rules of the app's own and of a design system win over the starter's, which are all in a layer before those.
    expect(css.replace(/@layer base \{\n(?: {2}.*\n|\n)*\}\n/g, '').trim()).toBe(
      (themed ? '@layer base;\n@import "@prismora/elements/css/theme.css";\n\n\n' : '') +
        '/* In a layer, so that every rule of your own, and those of a design system, win over these. */',
    )
    const pkg = readFileSync(join(root, 'package.json'), 'utf8')
    for (const [name, version] of Object.entries(libraries.prismora))
      expect(pkg.includes(`"${name}": "${version}"`)).toBe(themed)
    expect(readFileSync(join(root, 'src/components/Counter.tsx'), 'utf8')).not.toContain(
      '@prismora',
    )
  }
})

test('service starters keep catalogs with the UI and document the matching commands', () => {
  const root = temp()
  scaffold(parse('--kind', 'app-api', '--layout', 'services', '--with', 'i18n'), root, '1.0.0')
  const config = readFileSync(join(root, 'fyrqo.config.ts'), 'utf8')
  expect(config).toContain(`web: { entry: 'src/server.ts', port: 3100, i18n:`)
  expect(config.match(/i18n:/g)).toHaveLength(1)
  expect(existsSync(join(root, 'src/locales/es.po'))).toBe(true)
  const guide = readFileSync(join(root, 'AGENTS.md'), 'utf8')
  expect(guide).toContain(`fyrqo i18n extract --service web`)
  expect(guide).toContain('fyrqo dev --all')
})
