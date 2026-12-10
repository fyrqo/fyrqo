/**
 * What users get from npm: packs every public package, scaffolds an app with create-fyrqo,
 * installs from the tarballs, then builds, serves and type-checks it with a strict tsconfig
 * that doesn't allow `.ts` import paths (so only the published declarations can satisfy it).
 */
import { afterAll, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const root = join(import.meta.dir, '..')
const work = mkdtempSync(join(tmpdir(), 'fyrqo-pack-'))
afterAll(() => rmSync(work, { recursive: true, force: true }))

const run = (cmd: string[], cwd: string) => {
  const r = Bun.spawnSync(cmd, { cwd, stdout: 'pipe', stderr: 'pipe' })
  return { code: r.exitCode, out: `${r.stdout.toString()}${r.stderr.toString()}` }
}

test('a fresh app installs, builds, serves and type-checks from the packed packages', async () => {
  expect(run(['bun', 'scripts/build-types.ts'], root).code).toBe(0)
  const tarballs = join(work, 'tarballs')
  mkdirSync(tarballs)
  const map: Record<string, string> = {}
  for (const rel of new Bun.Glob('packages/**/package.json').scanSync(root)) {
    if (rel.includes('node_modules')) continue
    const pkg = JSON.parse(readFileSync(join(root, rel), 'utf8'))
    if (pkg.private) continue
    const packed = run(
      ['bun', 'pm', 'pack', '--destination', tarballs, '--quiet'],
      join(root, dirname(rel)),
    )
    expect(packed.code).toBe(0)
    const file = `${pkg.name.replace('@', '').replace('/', '-')}-${pkg.version}.tgz`
    const tar = run(['tar', 'tzf', join(tarballs, file)], root).out
    expect(tar).toContain('package/LICENSE')
    const manifest = run(
      ['tar', 'xzf', join(tarballs, file), '-O', 'package/package.json'],
      root,
    ).out
    expect(manifest).not.toContain('workspace:')
    map[pkg.name] = `file:${join(tarballs, file)}`
  }

  const create = map['create-fyrqo'] as string
  run(['tar', 'xzf', create.slice(5), '-C', work], root)
  expect(run(['bun', join(work, 'package', 'src', 'index.ts'), 'app'], work).code).toBe(0)
  const app = join(work, 'app')
  const pkg = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8'))
  pkg.dependencies.fyrqo = map.fyrqo
  pkg.overrides = map
  writeFileSync(join(app, 'package.json'), JSON.stringify(pkg))
  expect(run(['bun', 'install'], app).code).toBe(0)

  const build = run(['bun', 'run', 'build'], app)
  expect(build.code).toBe(0)
  const server = Bun.spawn(['bun', join(app, 'dist', 'index.js')], {
    env: { ...process.env, PORT: '4993' },
    stdout: 'ignore',
  })
  try {
    let html = ''
    for (let i = 0; i < 40 && !html; i++) {
      html = await fetch('http://localhost:4993/', { headers: { accept: 'text/html' } })
        .then((r) => r.text())
        .catch(() => '')
      if (!html) await Bun.sleep(100)
    }
    expect(html).toContain('<fyrqo-island')
  } finally {
    server.kill()
  }

  // Strict, and without allowImportingTsExtensions: only declarations can satisfy this.
  const tsconfig = JSON.parse(readFileSync(join(app, 'tsconfig.json'), 'utf8'))
  delete tsconfig.compilerOptions.allowImportingTsExtensions
  Object.assign(tsconfig.compilerOptions, {
    exactOptionalPropertyTypes: true,
    noPropertyAccessFromIndexSignature: true,
    noUnusedLocals: true,
    noImplicitOverride: true,
  })
  writeFileSync(join(app, 'tsconfig.json'), JSON.stringify(tsconfig))
  for (const rel of new Bun.Glob('src/**/*.tsx').scanSync(app)) {
    const file = join(app, rel)
    writeFileSync(file, readFileSync(file, 'utf8').replace(/\.tsx?'/g, "'"))
  }
  writeFileSync(
    join(app, 'src', 'typed.ts'),
    "import { signal } from 'fyrqo'\nexport const n: number = signal(1).value\n",
  )
  const tsc = run(['bunx', 'tsc', '--noEmit'], app)
  expect(tsc.out).toBe('')
  expect(tsc.code).toBe(0)
})

test('the packed Cloudflare adapter builds the app without wrangler installed', () => {
  const app = join(work, 'app')
  const pkg = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8'))
  pkg.dependencies['@fyrqo/adapter-cloudflare'] = pkg.overrides['@fyrqo/adapter-cloudflare']
  writeFileSync(join(app, 'package.json'), JSON.stringify(pkg))
  expect(run(['bun', 'install'], app).code).toBe(0)
  expect(existsSync(join(app, 'node_modules', 'wrangler'))).toBe(false)
  const config = join(app, 'fyrqo.config.ts')
  writeFileSync(
    config,
    readFileSync(config, 'utf8')
      .replace(
        "import { defineConfig } from 'fyrqo/config'",
        "import { cloudflareAdapter } from '@fyrqo/adapter-cloudflare'\nimport { defineConfig } from 'fyrqo/config'",
      )
      .replace('defineConfig({', 'defineConfig({\n  adapter: cloudflareAdapter(),'),
  )
  const build = run(['bun', 'run', 'build'], app)
  expect(build.code).toBe(0)
  const out = join(app, 'dist', 'cloudflare')
  expect(existsSync(join(out, 'worker', 'index.js'))).toBe(true)
  const wrangler = JSON.parse(readFileSync(join(out, 'wrangler.json'), 'utf8'))
  expect(wrangler.main).toBe('worker/index.js')
  expect(existsSync(join(app, '.wrangler', 'deploy', 'config.json'))).toBe(true)
})
