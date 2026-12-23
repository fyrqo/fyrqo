import { afterAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CLOUDFLARE_COMPATIBILITY_DATE, CLOUDFLARE_ROUTE_RULES_MAX } from '#config/defaults-hosts'
import {
  addChannelsObject,
  deployRedirect,
  exclusive,
  findConfigFile,
  flattenEnv,
  mergeWranglerConfig,
  type OwnedConfig,
  parseConfig,
  readAppConfig,
  rebasePaths,
  WranglerConfigError,
  workerFirstPatterns,
  workerName,
} from '../../../src/adapters/cloudflare/config.ts'

const workers: OwnedConfig = {
  target: 'workers',
  main: 'worker/index.js',
  assetsDirectory: 'assets',
  runWorkerFirst: false,
  name: 'fallback',
}

describe('mergeWranglerConfig', () => {
  test('Fyrqo owns main, the assets directory and not_found_handling; the app keeps the rest', () => {
    const { config, notes } = mergeWranglerConfig(
      {
        $schema: 'node_modules/wrangler/config-schema.json',
        name: 'my-app',
        kv_namespaces: [{ binding: 'KV', id: 'x' }],
        vars: { A: '1' },
        triggers: { crons: ['0 3 * * *'] },
      },
      workers,
    )
    expect(config).toEqual({
      name: 'my-app',
      main: 'worker/index.js',
      compatibility_date: CLOUDFLARE_COMPATIBILITY_DATE,
      compatibility_flags: ['nodejs_compat'],
      assets: {
        directory: 'assets',
        binding: 'ASSETS',
        run_worker_first: false,
        html_handling: 'drop-trailing-slash',
        not_found_handling: 'none',
      },
      kv_namespaces: [{ binding: 'KV', id: 'x' }],
      vars: { A: '1' },
      triggers: { crons: ['0 3 * * *'] },
    })
    expect(notes).toEqual([])
    // Keys come out in a readable order: what Fyrqo writes first.
    expect(Object.keys(config).slice(0, 5)).toEqual([
      'name',
      'main',
      'compatibility_date',
      'compatibility_flags',
      'assets',
    ])
  })

  test.each([
    ['assets.binding', { binding: 'STATIC' }, 'binding', 'STATIC'],
    ['assets.run_worker_first', { run_worker_first: ['/api/*'] }, 'run_worker_first', ['/api/*']],
    ['assets.html_handling', { html_handling: 'none' }, 'html_handling', 'none'],
  ])('the app wins for %s', (_label, assets, key, value) => {
    const { config } = mergeWranglerConfig({ assets }, workers)
    expect((config.assets as Record<string, unknown>)[key]).toEqual(value)
  })

  test('app.trailingSlash: always forces the slash on static files; never and ignore drop it', () => {
    const handling = (trailingSlash?: 'never' | 'always' | 'ignore') =>
      (
        mergeWranglerConfig({}, { ...workers, ...(trailingSlash ? { trailingSlash } : {}) }).config
          .assets as Record<string, unknown>
      ).html_handling
    expect(handling('always')).toBe('force-trailing-slash')
    for (const mode of [undefined, 'never', 'ignore'] as const)
      expect(handling(mode)).toBe('drop-trailing-slash')
    // The app's own setting still wins.
    const { config } = mergeWranglerConfig(
      { assets: { html_handling: 'none' } },
      { ...workers, trailingSlash: 'always' },
    )
    expect((config.assets as Record<string, unknown>).html_handling).toBe('none')
  })

  test("Fyrqo's run_worker_first is used when the app has none", () => {
    const { config } = mergeWranglerConfig({}, { ...workers, runWorkerFirst: ['/blog/*'] })
    expect((config.assets as Record<string, unknown>).run_worker_first).toEqual(['/blog/*'])
  })

  test('not_found_handling is always "none", with a note when the app asked otherwise', () => {
    const { config, notes } = mergeWranglerConfig(
      { assets: { not_found_handling: 'single-page-application' } },
      workers,
    )
    expect((config.assets as Record<string, unknown>).not_found_handling).toBe('none')
    expect(notes[0]).toContain('not_found_handling')
  })

  test('compatibility_date: the newer of the two; an older app date is raised with a note', () => {
    const newer = mergeWranglerConfig({ compatibility_date: '2099-01-01' }, workers)
    expect(newer.config.compatibility_date).toBe('2099-01-01')
    expect(newer.notes).toEqual([])
    const older = mergeWranglerConfig({ compatibility_date: '2024-01-01' }, workers)
    expect(older.config.compatibility_date).toBe(CLOUDFLARE_COMPATIBILITY_DATE)
    expect(older.notes).toEqual([
      `compatibility_date 2024-01-01 raised to ${CLOUDFLARE_COMPATIBILITY_DATE}, the date this Fyrqo release is tested at`,
    ])
  })

  test('compatibility_flags: the union, the app first', () => {
    expect(
      mergeWranglerConfig({ compatibility_flags: ['global_fetch_strictly_public'] }, workers).config
        .compatibility_flags,
    ).toEqual(['global_fetch_strictly_public', 'nodejs_compat'])
    expect(
      mergeWranglerConfig({ compatibility_flags: ['nodejs_compat'] }, workers).config
        .compatibility_flags,
    ).toEqual(['nodejs_compat'])
  })

  test('the name falls back to the package name; env is dropped', () => {
    const { config } = mergeWranglerConfig({ env: { staging: {} } }, workers)
    expect(config.name).toBe('fallback')
    expect('env' in config).toBe(false)
  })

  test('Pages: pages_build_output_dir, no main and no assets of its own', () => {
    const { config } = mergeWranglerConfig(
      { name: 'site', d1_databases: [{ binding: 'DB', database_id: 'x', database_name: 'm' }] },
      { target: 'pages', name: 'fallback' },
    )
    expect(config).toEqual({
      name: 'site',
      pages_build_output_dir: '.',
      compatibility_date: CLOUDFLARE_COMPATIBILITY_DATE,
      compatibility_flags: ['nodejs_compat'],
      d1_databases: [{ binding: 'DB', database_id: 'x', database_name: 'm' }],
    })
  })

  test.each([
    [{ main: 'src/index.ts' }, '"main" is written by Fyrqo'],
    [{ assets: { directory: 'public' } }, '"assets.directory" is written by Fyrqo'],
    [{ pages_build_output_dir: 'dist' }, '"pages_build_output_dir" is written by Fyrqo'],
    [{ assets: 'public' }, '"assets" must be an object'],
    [{ compatibility_date: 'yesterday' }, '"compatibility_date" must be a date'],
    [{ compatibility_flags: 'nodejs_compat' }, '"compatibility_flags" must be a list'],
    [
      { assets: { run_worker_first: Array.from({ length: 101 }, (_, i) => `/r${i}`) } },
      `"assets.run_worker_first" has 101 patterns; Cloudflare allows ${CLOUDFLARE_ROUTE_RULES_MAX}`,
    ],
  ])('refuses %#', (app, message) => {
    expect(() => mergeWranglerConfig(app, workers, 'wrangler.jsonc')).toThrow(WranglerConfigError)
    expect(() => mergeWranglerConfig(app, workers, 'wrangler.jsonc')).toThrow(
      `wrangler.jsonc: ${message}`,
    )
  })
})

describe('flattenEnv (Wrangler inheritance)', () => {
  const raw = {
    $schema: 'node_modules/wrangler/config-schema.json',
    name: 'app',
    compatibility_date: '2026-01-01',
    routes: ['example.com/*'],
    triggers: { crons: ['0 3 * * *'] },
    kv_namespaces: [{ binding: 'KV', id: 'prod' }],
    vars: { MODE: 'production' },
    d1_databases: [{ binding: 'DB', database_id: 'prod', database_name: 'main' }],
    keep_vars: true,
    env: {
      staging: {
        routes: ['staging.example.com/*'],
        kv_namespaces: [{ binding: 'KV', id: 'staging' }],
        vars: { MODE: 'staging' },
      },
      named: { name: 'custom', vars: {} },
    },
  }

  test('no env: the top level without env', () => {
    const { config } = flattenEnv(raw)
    expect(config.kv_namespaces).toEqual([{ binding: 'KV', id: 'prod' }])
    expect('env' in config).toBe(false)
  })

  test('inheritable keys come from the top level unless the env sets them', () => {
    const { config } = flattenEnv(raw, 'staging')
    expect(config.compatibility_date).toBe('2026-01-01')
    expect(config.triggers).toEqual({ crons: ['0 3 * * *'] })
    expect(config.routes).toEqual(['staging.example.com/*'])
  })

  test('bindings and vars are never inherited; a top-level one the env lacks is noted', () => {
    const { config, notes } = flattenEnv(raw, 'staging')
    expect(config.kv_namespaces).toEqual([{ binding: 'KV', id: 'staging' }])
    expect(config.vars).toEqual({ MODE: 'staging' })
    expect('d1_databases' in config).toBe(false)
    expect(notes).toEqual([
      '"d1_databases" is set at the top level but not in env.staging, so staging has none',
    ])
  })

  test('top-level-only keys stay; the name is <name>-<env> unless the env names itself', () => {
    expect(flattenEnv(raw, 'staging').config.keep_vars).toBe(true)
    expect(flattenEnv(raw, 'staging').config.name).toBe('app-staging')
    expect(flattenEnv(raw, 'named').config.name).toBe('custom')
    expect(flattenEnv({ ...raw, legacy_env: false }, 'staging').config.name).toBe('app')
  })

  test('an unknown environment is an error naming the ones there are', () => {
    expect(() => flattenEnv(raw, 'prod', 'wrangler.jsonc')).toThrow(
      'wrangler.jsonc: no environment "prod" (env.prod); it has: staging, named',
    )
  })
})

describe('reading the app config', () => {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-cf-config-'))
  afterAll(() => rmSync(root, { recursive: true, force: true }))

  test('JSONC with comments and trailing commas, and TOML', () => {
    expect(
      parseConfig('// mine\n{ "name": "a", /* x */ "vars": { "A": "1", }, }', 'wrangler.jsonc'),
    ).toEqual({ name: 'a', vars: { A: '1' } })
    expect(
      parseConfig('name = "a"\n[[kv_namespaces]]\nbinding = "KV"\nid = "x"\n', 'wrangler.toml'),
    ).toEqual({ name: 'a', kv_namespaces: [{ binding: 'KV', id: 'x' }] })
    expect(() => parseConfig('{', 'wrangler.jsonc')).toThrow(WranglerConfigError)
    expect(() => parseConfig('[]', 'wrangler.json')).toThrow('expected an object')
  })

  test("Wrangler's lookup order: wrangler.json, then .jsonc, then .toml", () => {
    expect(findConfigFile(root)).toBeUndefined()
    writeFileSync(join(root, 'wrangler.toml'), 'name = "t"\n')
    expect(findConfigFile(root)).toBe(join(root, 'wrangler.toml'))
    writeFileSync(join(root, 'wrangler.jsonc'), '{ "name": "c" }')
    expect(findConfigFile(root)).toBe(join(root, 'wrangler.jsonc'))
    writeFileSync(join(root, 'wrangler.json'), '{ "name": "j" }')
    expect(findConfigFile(root)).toBe(join(root, 'wrangler.json'))
    expect(findConfigFile(root, 'wrangler.toml')).toBe(join(root, 'wrangler.toml'))
    expect(() => findConfigFile(root, 'missing.jsonc')).toThrow('config file missing.jsonc')
    expect(readAppConfig(root)?.config).toEqual({ name: 'j' })
  })

  test('an environment without a config file is an error', () => {
    const empty = mkdtempSync(join(tmpdir(), 'fyrqo-cf-empty-'))
    expect(readAppConfig(empty)).toBeUndefined()
    expect(() => readAppConfig(empty, { env: 'staging' })).toThrow('environment "staging"')
    rmSync(empty, { recursive: true, force: true })
  })

  test('workerName: the package name, without scope, as a Worker name', () => {
    writeFileSync(join(root, 'package.json'), '{ "name": "@acme/My_App" }')
    expect(workerName(root)).toBe('my-app')
    writeFileSync(join(root, 'package.json'), '{ "name": "--a--b__--" }')
    expect(workerName(root)).toBe('a--b')
    // Was quadratic in a run of dashes (seconds on this).
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: `a${'-'.repeat(100_000)}b` }))
    const start = performance.now()
    expect(workerName(root)).toBe(`a${'-'.repeat(62)}`)
    expect(performance.now() - start).toBeLessThan(250)
  })

  test("workerName of a service: after the app's name, or as the config its own adapter picks says", () => {
    writeFileSync(join(root, 'package.json'), '{ "name": "shop" }')
    const web = { name: 'web', ownAdapter: false }
    const own = { name: 'web', ownAdapter: true }
    expect(workerName(root, {}, web)).toBe('shop-web')
    expect(workerName(root, { name: 'site' })).toBe('site')
    expect(workerName(root, { name: 'site' }, web)).toBe('site-web')
    // The project's adapter with `env` or `config` serves every service: its name is not one service's.
    expect(workerName(root, { name: 'site' }, web, true)).toBe('site-web')
    expect(workerName(root, { name: 'site' }, own)).toBe('site-web')
    expect(workerName(root, { name: 'site' }, own, true)).toBe('site')
    expect(workerName(root, {}, own, true)).toBe('shop-web')
  })
})

test('exclusive: the routes, however they are written, and the queues a Worker consumes', () => {
  expect(exclusive({ queues: { producers: [{ binding: 'Q', queue: 'q' }] } })).toEqual([])
  expect(
    exclusive({
      route: 'a.example/*',
      routes: ['b.example/*', { pattern: 'c.example', custom_domain: true }, { zone_id: 'z' }, 1],
      queues: { consumers: [{ queue: 'mail' }] },
    }),
  ).toEqual([
    'the route a.example/*',
    'the route b.example/*',
    'the route c.example',
    'the queue mail',
  ])
  expect(exclusive({ route: { pattern: 'd.example/*', zone_name: 'd.example' } })).toEqual([
    'the route d.example/*',
  ])
})

test('rebasePaths: paths Wrangler reads on deploy still point at the same files', () => {
  const config = rebasePaths(
    {
      tsconfig: 'tsconfig.worker.json',
      d1_databases: [{ binding: 'DB', migrations_dir: 'migrations' }, { binding: 'X' }],
      containers: [{ image: 'docker.io/acme/app:1' }],
    },
    '/app',
    '/app/dist/cloudflare',
  )
  expect(config.tsconfig).toBe('../../tsconfig.worker.json')
  expect(config.d1_databases).toEqual([
    { binding: 'DB', migrations_dir: '../../migrations' },
    { binding: 'X' },
  ])
  expect(config.containers).toEqual([{ image: 'docker.io/acme/app:1' }])
})

test('the deploy redirect points from .wrangler/deploy to the generated file', () => {
  expect(JSON.parse(deployRedirect('/app', '/app/dist/cloudflare/wrangler.json'))).toEqual({
    configPath: '../../dist/cloudflare/wrangler.json',
  })
})

test("runWorkerFirst: 'routes' turns route patterns into Worker-first globs", () => {
  expect(
    workerFirstPatterns(
      ['/', '/about', '/blog/[slug]', '/docs/[...rest]', '/api/users/[id]', '/api/users/me'],
      true,
    ),
  ).toEqual(['/', '/about', '/blog/*', '/docs/*', '/docs', '/api/users/*', '/_fyrqo/ch/*'])
  expect(workerFirstPatterns(['/'], false)).toEqual(['/'])
  // Cloudflare refuses a rule another one covers, and one over 100 characters.
  expect(workerFirstPatterns(['/', '/[[lang]]/shop', '/blog/[slug]'], true)).toEqual(['/*'])
  expect(workerFirstPatterns([`/${'a'.repeat(120)}`], false)).toEqual([`/${'a'.repeat(98)}*`])
})

test('addChannelsObject: keeps an app that binds it itself, refuses a clash', () => {
  const own = {
    durable_objects: { bindings: [{ name: 'FYRQO_CHANNELS', class_name: 'FyrqoChannels' }] },
    exports: { FyrqoChannels: { type: 'durable-object', storage: 'sqlite' } },
  }
  expect(addChannelsObject(own)).toEqual({ config: own, notes: [] })
  expect(() =>
    addChannelsObject({
      durable_objects: { bindings: [{ name: 'FYRQO_CHANNELS', class_name: 'Mine' }] },
    }),
  ).toThrow('durable_objects binding "FYRQO_CHANNELS" is Fyrqo\'s')
})
