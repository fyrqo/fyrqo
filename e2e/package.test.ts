/**
 * What users get from npm: packs the two public packages (fyrqo, create-fyrqo), scaffolds an app with create-fyrqo,
 * installs from the tarballs, then builds, serves and type-checks it with a strict tsconfig
 * that doesn't allow `.ts` import paths (so only the published declarations can satisfy it).
 */
import { afterAll, expect, test } from 'bun:test'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  FEATURE_PACKAGES,
  type Feature,
  installCommand,
  installDocs,
} from '../packages/fyrqo/src/config/packages.ts'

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
    const file = `${pkg.name.replaceAll('@', '').replaceAll('/', '-')}-${pkg.version}.tgz`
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
  // The version being checked may not exist on npm yet. Install the packed dependency below.
  const setup = ['--yes', '--no-install', '--no-git']
  expect(run(['bun', join(work, 'package', 'src', 'index.ts'), 'app', ...setup], work).code).toBe(0)
  const app = join(work, 'app')
  const pkg = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8'))
  // One package: the app depends on fyrqo alone (RFC 0010).
  expect(Object.keys(pkg.dependencies)).toEqual(['fyrqo'])
  pkg.dependencies.fyrqo = map.fyrqo
  writeFileSync(join(app, 'package.json'), JSON.stringify(pkg))
  expect(run(['bun', 'install'], app).code).toBe(0)

  const bin = join(app, 'node_modules/fyrqo/bin/fyrqo.ts')
  const init = ['bun', bin, 'init', '--root', join(work, 'api'), '--kind', 'api', ...setup]
  expect(run([...init, '--dry-run'], app).code).toBe(0)
  expect(existsSync(join(work, 'api'))).toBe(false)
  expect(run(init, app).code).toBe(0)
  expect(existsSync(join(work, 'api/src/routes/api/hello/+server.ts'))).toBe(true)
  expect(run(['bun', bin, 'g', 'page', 'help'], app).code).toBe(0)
  const build = run(['bun', 'run', 'build'], app)
  expect(build.code).toBe(0)
  const server = Bun.spawn(['bun', join(app, 'dist', 'index.js')], {
    env: { ...process.env, PORT: '4993', FYRQO_WORKERS: '1' },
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
  expect(existsSync(join(app, 'node_modules', 'wrangler'))).toBe(false)
  const config = join(app, 'fyrqo.config.ts')
  writeFileSync(
    config,
    readFileSync(config, 'utf8')
      .replace(
        "import { defineConfig } from 'fyrqo/config'",
        "import { cloudflareAdapter } from 'fyrqo/adapters/cloudflare'\nimport { defineConfig } from 'fyrqo/config'",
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

test("a feature whose packages the app hasn't installed fails with their install command; installed, it builds", () => {
  // fyrqo lists none of them, not even as optional peers (RFC 0013): this app has none.
  const app = join(work, 'app')
  const src = join(app, 'src')
  const fixtures = join(root, 'packages', 'fyrqo', 'test', 'cli', 'fixtures', 'images')
  const setConfig = (options: string) =>
    writeFileSync(
      join(app, 'fyrqo.config.ts'),
      `import { defineConfig } from 'fyrqo/config'\n\nexport default defineConfig({ ${options} })\n`,
    )
  const page = (route: string, code: string) => {
    mkdirSync(join(src, 'routes', route), { recursive: true })
    writeFileSync(join(src, 'routes', route, '+page.tsx'), code)
  }
  const failsWith = (feature: Feature) => {
    const build = run(['bun', 'run', 'build'], app)
    expect(build.code).not.toBe(0)
    expect(build.out).toContain(FEATURE_PACKAGES[feature].feature)
    expect(build.out).toContain(`\`${installCommand(feature)}\` (${installDocs(feature)})`)
  }
  const photo = `import { Image } from 'fyrqo/image'
import photo from '../../photo.jpg'

export const prerender = true

export default function Photo() {
  return <Image src={photo} alt="A photo" />
}
`
  const counter = join(src, 'components', 'Counter.tsx')
  const island = readFileSync(counter, 'utf8')
  const tauri = `import { installTauri } from 'fyrqo/tauri/client'\n${island.replace(
    'const count = signal(0)',
    'installTauri()\n  const count = signal(0)',
  )}`

  // <Image> with a JPEG.
  copyFileSync(join(fixtures, 'photo.jpg'), join(src, 'photo.jpg'))
  page('photo', photo)
  setConfig('')
  failsWith('images')
  rmSync(join(src, 'routes', 'photo'), { recursive: true })
  // An SVG icon.
  setConfig("icon: 'public/favicon.svg'")
  failsWith('icons')
  // Link preview images, on a prerendered page.
  page('card', 'export const prerender = true\n\nexport default () => <h1>Card</h1>\n')
  setConfig("og: { site: 'https://example.com', name: 'Example' }")
  failsWith('og')
  // The Tauri client in an island.
  setConfig('')
  writeFileSync(counter, tauri)
  failsWith('tauri')

  // The commands the errors give.
  for (const feature of ['images', 'icons', 'og', 'tauri'] as const) {
    const install = run(installCommand(feature).split(' '), app)
    expect(install.code, install.out).toBe(0)
  }
  page('photo', photo)
  setConfig("icon: 'public/favicon.svg', og: { site: 'https://example.com', name: 'Example' }")
  const build = run(['bun', 'run', 'build'], app)
  expect(build.code, build.out).toBe(0)
  const built = [...new Bun.Glob('dist/**/*').scanSync({ cwd: app, dot: true })]
  for (const file of [
    /_fyrqo\/img\/photo\.\w+\.\d+\.avif$/,
    /icons\/apple-touch-icon\.png$/,
    /og\/card\.png$/,
  ])
    expect(built.some((f) => file.test(f))).toBe(true)
})
