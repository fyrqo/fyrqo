import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, renameSync, rmSync, symlinkSync } from 'node:fs'
import { join, relative } from 'node:path'
import { moduleResolver, type ResolverOptions } from '../../src/cli/module-resolver.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

const json = (value: unknown): string => JSON.stringify(value)

let root = ''
beforeAll(() => {
  const files = [
    'app/src/lib/cart.ts',
    'app/src/lib/both.tsx',
    'app/src/lib/both.ts',
    'app/src/lib/esm.mts',
    'app/src/lib/icon.svg',
    'app/src/stores/index.ts',
    'app/src/widgets/entry.ts',
    'app/src/widgets/index.ts',
    'app/src/special/x.ts',
    'app/src/special/$$.ts',
    'packages/shop/src/index.ts',
    'packages/shop/src/hooks/useCart.ts',
    'packages/shop/src/internal/api.ts',
    'packages/shop/lib/price.ts',
    'app/node_modules/plain/esm.js',
    'app/node_modules/plain/main.js',
    'app/node_modules/plain/lib/a.js',
    'app/node_modules/web/main.js',
    'app/node_modules/web/web.js',
    'app/node_modules/dot/index.js',
    'app/node_modules/moved/index.js',
    'app/node_modules/nested/lib/index.js',
    'app/node_modules/@acme/split/browser.js',
    'app/node_modules/@acme/split/server.js',
    'app/node_modules/@acme/split/types.d.ts',
    'app/node_modules/@acme/split/only-node.js',
  ]
  root = create({
    ...Object.fromEntries(files.map((f) => [f, ''])),
    // Named like a package it uses: without `exports`, its name does not mean itself.
    'app/package.json': json({
      name: 'plain',
      imports: { '#lib/*': './src/lib/*.ts', '#shop': '@acme/shop' },
    }),
    'app/tsconfig.json': '{ "extends": ["@acme/tsconfig/app.json", "./tsconfig.paths.json"] }',
    'app/tsconfig.paths.json': `{
      // The longest pattern wins, and the targets of one are tried in order.
      "compilerOptions": { "paths": {
        "~/lib/special/*": ["./src/special/*"], "~/*": ["./gone/*", "./src/*"], "cart": ["./src/lib/cart.ts"],
        "simple": ["./node_modules/plain"], },
      }
    }`,
    'app/node_modules/@acme/tsconfig/package.json': json({ name: '@acme/tsconfig' }),
    'app/node_modules/@acme/tsconfig/app.json': json({ compilerOptions: { strict: true } }),
    'packages/shop/package.json': json({
      name: '@acme/shop',
      exports: { '.': './src/index.ts', './*': './src/hooks/*.ts', './internal/*': null },
    }),
    'packages/shop/tsconfig.json': json({ compilerOptions: { baseUrl: '.' } }),
    'app/src/widgets/package.json': json({ main: './entry.js' }),
    'app/node_modules/plain/package.json': json({ main: './main', module: 'esm.js' }),
    'app/node_modules/web/package.json': json({ main: './main.js', browser: './web.js' }),
    'app/node_modules/dot/package.json': json({ main: '.', browser: { './a.js': './b.js' } }),
    'app/node_modules/moved/package.json': json({ main: './gone.js' }),
    'app/node_modules/nested/package.json': json({ main: './lib' }),
    'app/node_modules/@acme/split/package.json': json({
      exports: {
        '.': { types: './types.d.ts', node: './server.js', browser: './browser.js' },
        './node': { node: ['./only-node.js'] },
      },
    }),
  })
  mkdirSync(join(root, 'app/node_modules/@acme'), { recursive: true })
  symlinkSync(join(root, 'packages/shop'), join(root, 'app/node_modules/@acme/shop'), 'dir')
  symlinkSync(join(root, 'packages/shop/src/hooks'), join(root, 'app/src/shared'), 'dir')
})

/** The file `source` leads to in a component, from the root of the workspace. */
function at(source: string, from = 'app/src/components', options?: ResolverOptions) {
  const file = moduleResolver(options)(source, join(root, from))
  return file && relative(root, file).split('\\').join('/')
}

describe('module resolver', () => {
  test('a path: whole, without its extension, as .js, a folder', () => {
    for (const path of ['../lib/cart.ts', '../lib/cart', '../lib/cart.js'])
      expect(at(path)).toBe('app/src/lib/cart.ts')
    expect(at('../lib/both')).toBe('app/src/lib/both.tsx')
    expect(at('../lib/esm.mjs')).toBe('app/src/lib/esm.mts')
    expect(at('../stores')).toBe('app/src/stores/index.ts')
    expect(at('..', 'app/src/stores/sub')).toBe('app/src/stores/index.ts')
    expect(at('../widgets')).toBe('app/src/widgets/entry.ts')
    expect(at('../lib/icon.svg')).toBe('app/src/lib/icon.svg')
    // What a linked folder imports is found next to the files it links to.
    expect(at('../shared/useCart')).toBe('packages/shop/src/hooks/useCart.ts')
    for (const path of ['../lib', '../lib/gone', '../lib/cart.ts/x'])
      expect(at(path)).toBeUndefined()
  })

  test("a tsconfig's paths, through what it extends, and its baseUrl", () => {
    expect(at('~/lib/cart')).toBe('app/src/lib/cart.ts')
    expect(at('~/stores')).toBe('app/src/stores/index.ts')
    expect(at('~/lib/special/x')).toBe('app/src/special/x.ts')
    expect(at('~/lib/special/$$')).toBe('app/src/special/$$.ts')
    expect(at('cart')).toBe('app/src/lib/cart.ts')
    expect(at('simple')).toBe('app/node_modules/plain/esm.js')
    // Another package of the workspace has its own.
    expect(at('lib/price', 'packages/shop/src/hooks')).toBe('packages/shop/lib/price.ts')
    expect(at('~/lib/cart', 'packages/shop/src/hooks')).toBeUndefined()
  })

  test('a package: its exports, for the browser first, its main, a linked workspace', () => {
    expect(at('@acme/shop')).toBe('packages/shop/src/index.ts')
    expect(at('@acme/shop/useCart')).toBe('packages/shop/src/hooks/useCart.ts')
    expect(at('@acme/shop/internal/api')).toBeUndefined()
    expect(at('@acme/split')).toBe('app/node_modules/@acme/split/browser.js')
    expect(at('@acme/split/node')).toBe('app/node_modules/@acme/split/only-node.js')
    expect(at('@acme/split/types.d.ts')).toBeUndefined()
    expect(at('plain')).toBe('app/node_modules/plain/esm.js')
    expect(at('plain/lib/a')).toBe('app/node_modules/plain/lib/a.js')
    expect(at('web')).toBe('app/node_modules/web/web.js')
    expect(at('nested')).toBe('app/node_modules/nested/lib/index.js')
    for (const name of ['dot', 'moved']) expect(at(name)).toBe(`app/node_modules/${name}/index.js`)
    // Its own files may use its name too, without a link to it.
    expect(at('@acme/shop/useCart', 'packages/shop/src')).toBe('packages/shop/src/hooks/useCart.ts')
    expect(at('#lib/cart')).toBe('app/src/lib/cart.ts')
    expect(at('#shop')).toBe('packages/shop/src/index.ts')
    for (const source of ['missing', '#missing', 'node:fs', 'virtual:x', '']) {
      expect(at(source)).toBeUndefined()
    }
  })

  test("Vite's aliases and paths from its root", () => {
    const options = {
      root: join(root, 'app'),
      alias: [
        { find: '@', replacement: join(root, 'app/src') },
        { find: /^\$(\w+)$/, replacement: '/src/lib/$1.ts' },
      ],
    }
    expect(at('@/lib/cart', undefined, options)).toBe('app/src/lib/cart.ts')
    expect(at('$cart', undefined, options)).toBe('app/src/lib/cart.ts')
    expect(at('/src/stores', undefined, options)).toBe('app/src/stores/index.ts')
    // `@acme/…` is not below `@`.
    expect(at('@acme/shop', undefined, options)).toBe('packages/shop/src/index.ts')
  })

  test('each build sees the disk as it is', () => {
    expect(at('~/late')).toBeUndefined()
    renameSync(join(root, 'app/src/lib/esm.mts'), join(root, 'app/src/late.ts'))
    expect(at('~/late')).toBe('app/src/late.ts')
    rmSync(join(root, 'app/src/late.ts'))
    expect(at('~/late')).toBeUndefined()
  })
})
