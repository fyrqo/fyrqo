import { afterAll, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { run } from '../../src/cli/cli.ts'
import {
  bundleProperty,
  type Component,
  cargoGraph,
  cycloneDx,
  licenses,
  lockIntegrity,
  markBundled,
  npmGraph,
  npmPurl,
  sbomTime,
  sriHashes,
  writeAppSbom,
} from '../../src/cli/sbom.ts'
import { buildApp, island, PAGE, projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

const pkg = (name: string, version: string, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ name, version, ...extra })

/** An app with nested, scoped, optional, peer and dev dependencies, installed as npm lays them out. */
function installedApp(): string {
  return create({
    'package.json': pkg('shop', '1.2.0', {
      license: 'MIT',
      dependencies: { a: '^1', '@s/c': '^1' },
      optionalDependencies: { gone: '^1' },
      devDependencies: { d: '^1', a: '^1' },
    }),
    'node_modules/a/package.json': pkg('a', '1.0.0', {
      license: 'MIT/Apache-2.0',
      dependencies: { b: '^2' },
      peerDependencies: { absent: '*' },
    }),
    'node_modules/a/node_modules/b/package.json': pkg('b', '2.0.0'),
    'node_modules/b/package.json': pkg('b', '1.0.0', { license: 'SEE LICENSE IN LICENSE.md' }),
    'node_modules/@s/c/package.json': pkg('@s/c', '1.0.0'),
    'node_modules/d/package.json': pkg('d', '1.0.0', { dependencies: { b: '^1' } }),
    'node_modules/d/index.js': 'export const d = 1\n',
    'src/routes/index.tsx': 'export default () => null\n',
    'package-lock.json': JSON.stringify({
      lockfileVersion: 3,
      packages: {
        '': { name: 'shop' },
        'node_modules/a': { version: '1.0.0', integrity: 'sha512-AAAA' },
        'node_modules/a/node_modules/b': { version: '2.0.0', integrity: 'sha256-3q2+7w==' },
      },
    }),
  })
}

const byRef = (components: Map<string, Component>, ref: string): Component | undefined =>
  components.get(ref)

describe('npm packages', () => {
  test('the installed tree: dependencies required, devDependencies excluded, nested versions apart', () => {
    const root = installedApp()
    const g = npmGraph(root, { dev: true })
    expect([...g.components.keys()].sort()).toEqual([
      'npm:@s/c@1.0.0',
      'npm:a@1.0.0',
      'npm:b@1.0.0',
      'npm:b@2.0.0',
      'npm:d@1.0.0',
    ])
    expect(g.roots).toEqual(['npm:a@1.0.0', 'npm:@s/c@1.0.0', 'npm:d@1.0.0'])
    expect(g.edges.get('npm:a@1.0.0')).toEqual(new Set(['npm:b@2.0.0']))
    expect(g.edges.get('npm:d@1.0.0')).toEqual(new Set(['npm:b@1.0.0']))
    // `a` is a devDependency too: reached by a dependency first, it is required.
    expect(byRef(g.components, 'npm:a@1.0.0')).toEqual({
      'bom-ref': 'npm:a@1.0.0',
      type: 'library',
      name: 'a',
      version: '1.0.0',
      purl: 'pkg:npm/a@1.0.0',
      scope: 'required',
      licenses: [{ expression: 'MIT OR Apache-2.0' }],
      hashes: [{ alg: 'SHA-512', content: '000000' }],
    })
    expect(byRef(g.components, 'npm:b@2.0.0')?.hashes).toEqual([
      { alg: 'SHA-256', content: 'deadbeef' },
    ])
    expect(byRef(g.components, 'npm:d@1.0.0')?.scope).toBe('excluded')
    expect(byRef(g.components, 'npm:b@1.0.0')?.licenses).toEqual([
      { license: { name: 'SEE LICENSE IN LICENSE.md' } },
    ])
    expect(byRef(g.components, 'npm:@s/c@1.0.0')?.purl).toBe('pkg:npm/%40s/c@1.0.0')
    // Without `dev`, the build tools are left out.
    expect([...npmGraph(root).components.keys()].sort()).toEqual([
      'npm:@s/c@1.0.0',
      'npm:a@1.0.0',
      'npm:b@2.0.0',
    ])
  })

  test('what the browser build bundled is marked, and a bundled package the tree lacks is added', () => {
    const root = installedApp()
    const g = npmGraph(root, { dev: true })
    const elsewhere = create({
      'package.json': pkg('runtime', '3.0.0'),
      'src/dom/x.ts': '',
      'src/dom/package.json': '{ "type": "module" }',
    })
    const marked = markBundled(
      g,
      [
        join(root, 'node_modules/d/index.js'),
        join(root, 'src/routes/index.tsx'),
        join(elsewhere, 'src/dom/x.ts'),
      ],
      'npm:shop@1.2.0',
      'client',
    )
    expect(marked).toEqual(['d@1.0.0', 'runtime@3.0.0'])
    // Bundled into the browser: it runs for every visitor, so it is no longer a build tool.
    expect(byRef(g.components, 'npm:d@1.0.0')).toMatchObject({
      scope: 'required',
      properties: [bundleProperty('client')],
    })
    expect(byRef(g.components, 'npm:runtime@3.0.0')?.properties).toEqual([bundleProperty('client')])
    expect(g.roots).toContain('npm:runtime@3.0.0')
  })

  test('integrity from bun.lock and package-lock.json, as hex', () => {
    const bunLock = `{
      "lockfileVersion": 1,
      "packages": {
        "a": ["a@1.0.0", "", { "dependencies": { "b": "2" } }, "sha512-AAAA"],
        "w": ["w@workspace:packages/w"],
      },
    }`
    expect(lockIntegrity('/x/bun.lock', bunLock)).toEqual(new Map([['a@1.0.0', 'sha512-AAAA']]))
    expect(sriHashes('sha512-AAAA')).toEqual([{ alg: 'SHA-512', content: '000000' }])
    expect(sriHashes('md5-AAAA')).toBeUndefined()
    expect(sriHashes(undefined)).toBeUndefined()
    expect(npmPurl('@fyrqo/dom', '1.0.0-beta.1')).toBe('pkg:npm/%40fyrqo/dom@1.0.0-beta.1')
    expect(licenses('(MIT OR Apache-2.0) AND BSD-3-Clause')).toEqual([
      { expression: '(MIT OR Apache-2.0) AND BSD-3-Clause' },
    ])
  })
})

describe('crates', () => {
  const metadata = {
    packages: [
      { id: 'path+file:///app#app@0.1.0', name: 'app', version: '0.1.0', source: null },
      {
        id: 'registry+https://github.com/rust-lang/crates.io-index#serde@1.0.0',
        name: 'serde',
        version: '1.0.0',
        license: 'MIT OR Apache-2.0',
        source: 'registry+https://github.com/rust-lang/crates.io-index',
      },
      {
        id: 'registry+https://github.com/rust-lang/crates.io-index#cc@1.2.0',
        name: 'cc',
        version: '1.2.0',
        source: 'registry+https://github.com/rust-lang/crates.io-index',
      },
      {
        id: 'registry+https://github.com/rust-lang/crates.io-index#tester@0.1.0',
        name: 'tester',
        version: '0.1.0',
        source: 'registry+https://github.com/rust-lang/crates.io-index',
      },
      { id: 'path+file:///mine#mine@0.2.0', name: 'mine', version: '0.2.0', license: 'MIT' },
    ],
    resolve: {
      root: 'path+file:///app#app@0.1.0',
      nodes: [
        {
          id: 'path+file:///app#app@0.1.0',
          deps: [
            {
              pkg: 'registry+https://github.com/rust-lang/crates.io-index#serde@1.0.0',
              dep_kinds: [{ kind: null }],
            },
            {
              pkg: 'registry+https://github.com/rust-lang/crates.io-index#cc@1.2.0',
              dep_kinds: [{ kind: 'build' }],
            },
            {
              pkg: 'registry+https://github.com/rust-lang/crates.io-index#tester@0.1.0',
              dep_kinds: [{ kind: 'dev' }],
            },
            { pkg: 'path+file:///mine#mine@0.2.0', dep_kinds: [{ kind: null }] },
          ],
        },
        {
          id: 'path+file:///mine#mine@0.2.0',
          deps: [
            {
              pkg: 'registry+https://github.com/rust-lang/crates.io-index#serde@1.0.0',
              dep_kinds: [{ kind: null }, { kind: 'dev' }],
            },
          ],
        },
      ],
    },
  }
  const lock = `version = 4

[[package]]
name = "serde"
version = "1.0.0"
source = "registry+https://github.com/rust-lang/crates.io-index"
checksum = "abc123"
`

  test('the crates a binary is built from: build-dependencies kept, dev-dependencies left out', () => {
    const g = cargoGraph(metadata, lock)
    expect(g.roots).toEqual(['cargo:serde@1.0.0', 'cargo:cc@1.2.0', 'cargo:mine@0.2.0'])
    expect([...g.components.keys()].sort()).toEqual([
      'cargo:cc@1.2.0',
      'cargo:mine@0.2.0',
      'cargo:serde@1.0.0',
    ])
    expect(byRef(g.components, 'cargo:serde@1.0.0')).toEqual({
      'bom-ref': 'cargo:serde@1.0.0',
      type: 'library',
      name: 'serde',
      version: '1.0.0',
      purl: 'pkg:cargo/serde@1.0.0',
      scope: 'required',
      licenses: [{ expression: 'MIT OR Apache-2.0' }],
      hashes: [{ alg: 'SHA-256', content: 'abc123' }],
    })
    // A path crate has no registry address.
    expect(byRef(g.components, 'cargo:mine@0.2.0')?.purl).toBeUndefined()
    expect(g.edges.get('cargo:mine@0.2.0')).toEqual(new Set(['cargo:serde@1.0.0']))
    // A crate as the subject: its own dependencies, from another root.
    expect(cargoGraph(metadata, lock, 'path+file:///mine#mine@0.2.0').roots).toEqual([
      'cargo:serde@1.0.0',
    ])
  })
})

describe('the document', () => {
  const subject: Component = {
    'bom-ref': 'npm:shop@1.2.0',
    type: 'application',
    name: 'shop',
    version: '1.2.0',
  }

  test('CycloneDX 1.7, sorted, its serial number derived from the content', () => {
    const root = installedApp()
    const input = {
      component: subject,
      graphs: [npmGraph(root, { dev: true })],
      tools: [{ name: 'fyrqo', version: '9.9.9' }],
      timestamp: sbomTime({ SOURCE_DATE_EPOCH: '1700000000' }),
    }
    const doc = cycloneDx(input)
    expect(doc).toMatchObject({
      $schema: 'http://cyclonedx.org/schema/bom-1.7.schema.json',
      bomFormat: 'CycloneDX',
      specVersion: '1.7',
      version: 1,
      metadata: {
        timestamp: '2023-11-14T22:13:20Z',
        tools: { components: [{ type: 'application', name: 'fyrqo', version: '9.9.9' }] },
        component: subject,
      },
    })
    expect(String(doc.serialNumber)).toMatch(
      /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    )
    expect(JSON.stringify(cycloneDx(input))).toBe(JSON.stringify(doc))
    expect(cycloneDx({ ...input, timestamp: '2024-01-01T00:00:00Z' }).serialNumber).not.toBe(
      doc.serialNumber,
    )
    expect(doc.dependencies).toEqual([
      { ref: 'npm:shop@1.2.0', dependsOn: ['npm:@s/c@1.0.0', 'npm:a@1.0.0', 'npm:d@1.0.0'] },
      { ref: 'npm:@s/c@1.0.0', dependsOn: [] },
      { ref: 'npm:a@1.0.0', dependsOn: ['npm:b@2.0.0'] },
      { ref: 'npm:b@1.0.0', dependsOn: [] },
      { ref: 'npm:b@2.0.0', dependsOn: [] },
      { ref: 'npm:d@1.0.0', dependsOn: ['npm:b@1.0.0'] },
    ])
  })

  test('no SOURCE_DATE_EPOCH: the time now, to the second', () => {
    expect(sbomTime({})).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/)
  })
})

test('fyrqo build --sbom: the app, its packages, and Fyrqo marked as bundled into the browser', async () => {
  const root = create({
    'package.json': pkg('shop', '1.2.0', { license: 'MIT' }),
    'src/components/Cart.tsx': island(),
    'src/routes/+page.tsx': PAGE,
  })
  const result = await buildApp(root)
  // Fyrqo's runtime, resolved by the build: the files of the browser bundle include it.
  expect(result.clientInputs.some((f) => f.includes(join('src', 'dom')))).toBe(true)
  const file = join(root, 'dist', 'sbom.cdx.json')
  const client = writeAppSbom({
    root,
    file,
    clientInputs: result.clientInputs,
    serverInputs: result.serverInputs,
    fyrqoVersion: '9.9.9',
    timestamp: '2026-01-01T00:00:00Z',
  })
  const fyrqo: unknown = JSON.parse(
    readFileSync(join(import.meta.dir, '..', '..', 'package.json'), 'utf8'),
  )
  const version = typeof fyrqo === 'object' && fyrqo && 'version' in fyrqo ? fyrqo.version : ''
  expect(client).toEqual([`fyrqo@${version}`])
  const doc: unknown = JSON.parse(readFileSync(file, 'utf8'))
  expect(doc).toMatchObject({
    specVersion: '1.7',
    metadata: {
      component: { name: 'shop', version: '1.2.0', licenses: [{ expression: 'MIT' }] },
    },
    components: [
      {
        name: 'fyrqo',
        purl: `pkg:npm/fyrqo@${version}`,
        scope: 'required',
        properties: [bundleProperty('client'), bundleProperty('server')],
      },
    ],
  })
})

test('what runs on the server is listed as required, wherever its package.json has it', async () => {
  const lib = (
    name: string,
    version: string | undefined,
    more: object = {},
    code = `'${name}'`,
  ) => ({
    [`${name}/package.json`]: JSON.stringify({ name, version, main: 'index.js', ...more }),
    [`${name}/index.js`]: `export const text = ${code}`,
  })
  const root = create({
    'package.json': pkg('shop', '1.2.0', {
      dependencies: { '@acme/ui': 'workspace:*', idle: '1.0.0' },
      devDependencies: { 'server-lib': '1.0.0', 'dev-tool': '1.0.0', 'with-native': '1.0.0' },
    }),
    'src/routes/+page.tsx': `import { text as ui } from '@acme/ui'
import { text as hoisted } from 'hoisted'
import { text as server } from 'server-lib'
import { text as native } from 'with-native'
export const loader = () => server + hoisted + ui + native
export default ({ data }) => <p>{data}</p>`,
    ...Object.fromEntries(
      Object.entries({
        // A workspace package: never published, so it has no version.
        ...lib('@acme/ui', undefined, { private: true, dependencies: { 'left-like': '1.0.0' } }),
        ...lib('left-like', '1.0.0'),
        ...lib('server-lib', '1.0.0', { dependencies: { hoisted: '2.0.0' } }),
        ...lib('hoisted', '2.0.0'),
        ...lib('dev-tool', '1.0.0'),
        ...lib('idle', '1.0.0'),
        // Copied next to the server with the part for this machine, which no import names.
        ...lib('with-native', '1.0.0', { optionalDependencies: { 'native-part': '1.0.0' } }),
        ...lib('native-part', '1.0.0', { os: [process.platform], cpu: [process.arch] }),
      }).map(([file, source]) => [`node_modules/${file}`, source]),
    ),
  })
  await run(['build', '--sbom', '--root', root])
  const doc: { components: Component[] } = JSON.parse(
    readFileSync(join(root, 'dist', 'sbom.cdx.json'), 'utf8'),
  )
  const listed = Object.fromEntries(
    doc.components
      .filter(({ name }) => name !== 'fyrqo')
      .map((c) => [
        `${c.name}@${c.version}`,
        [c.scope, ...(c.properties ?? []).map((p) => p.value)].join(' '),
      ]),
  )
  expect(listed).toEqual({
    '@acme/ui@0.0.0': 'required server',
    'dev-tool@1.0.0': 'excluded',
    'hoisted@2.0.0': 'required server',
    'idle@1.0.0': 'required',
    'left-like@1.0.0': 'required',
    'native-part@1.0.0': 'required server',
    'server-lib@1.0.0': 'required server',
    'with-native@1.0.0': 'required server',
  })
  // No registry has it, so it has no address there.
  expect(doc.components.find(({ name }) => name === '@acme/ui')?.purl).toBeUndefined()
})
