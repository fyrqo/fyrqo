import { afterAll, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TAURI_ANDROID_BODY } from '#config/defaults-hosts'
import { tauri } from '../../../src/targets/tauri/index.ts'
import { tauriFiles } from '../../../src/targets/tauri/init.ts'
import { projects } from '../../cli/fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

const base = {
  root: '/app',
  name: 'Notes',
  identifier: 'com.example.notes',
  outDir: '/app/dist',
  devUrl: 'http://localhost:3977',
}

test('TS runtime: a window on the static build, no Rust deps', () => {
  const f = tauriFiles({ ...base, runtime: 'ts' })
  const conf = JSON.parse(f['tauri.conf.json'] as string)
  expect(conf.build).toMatchObject({
    frontendDist: '../dist/tauri',
    devUrl: 'http://localhost:3977',
  })
  expect(conf.app.windows).toHaveLength(1)
  expect(conf.bundle.resources).toBeUndefined()
  expect(f['Cargo.toml']).not.toContain('fyrqo')
  expect(f['src/lib.rs']).toContain('tauri::Builder::default()')
})

test('Rust runtime: custom scheme, IPC commands, bundled app data, linked crates', async () => {
  const f = tauriFiles({
    ...base,
    runtime: 'rust',
    crates: [{ package: 'notes-server', dir: '/app/server' }],
    fyrqoTauriDep: '{ path = "/repo/crates/fyrqo-tauri" }',
  })
  const conf = JSON.parse(f['tauri.conf.json'] as string)
  expect(conf.build.frontendDist).toBe('../dist/tauri/frontend')
  expect(conf.app.windows).toEqual([])
  expect(conf.bundle.resources).toEqual({ '../dist/tauri/fyrqo/': 'fyrqo/' })
  expect(f['Cargo.toml']).toContain('"notes-server" = { path = "../server" }')
  expect(f['Cargo.toml']).toContain('fyrqo-tauri = { path = "/repo/crates/fyrqo-tauri" }')
  const lib = f['src/lib.rs'] as string
  expect(lib).toContain('#[path = "../../dist/tauri/app.rs"]')
  expect(lib).toContain('register_asynchronous_uri_scheme_protocol(fyrqo_tauri::SCHEME')
  expect(lib).toContain('generate_handler![fyrqo_open, fyrqo_send, fyrqo_close]')
  // The user's own folder for what the app stores, and an end for its jobs.
  expect(lib).toContain('Handler::load_in(app::app(), &dist, &data)')
  expect(lib).toContain('handler.stop()')
  const cap = JSON.parse(f['capabilities/default.json'] as string)
  expect(cap.permissions).toContain('core:app:allow-exit')
  expect(cap.remote.urls).toContain('fyrqo://localhost/*')
  // The generated Rust is valid syntax (Tauri itself needs system libraries to compile).
  // (From stdin, so rustfmt parses without resolving `mod app`.)
  const rustfmt = Bun.which('rustfmt') ?? join(process.env.HOME ?? '', '.cargo', 'bin', 'rustfmt')
  if (existsSync(rustfmt)) {
    const r = Bun.spawn([rustfmt, '--edition', '2024', '--emit', 'stdout'], {
      stdin: 'pipe',
      stdout: 'ignore',
      stderr: 'pipe',
    })
    r.stdin.write(lib)
    await r.stdin.end()
    expect(await new Response(r.stderr).text()).toBe('')
    expect(await r.exited).toBe(0)
  }
})

test('the adapter bundles the embedded app: client files, server JSON, app.rs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-tauri-app-'))
  const outDir = join(root, 'dist')
  mkdirSync(join(outDir, 'client', '_fyrqo'), { recursive: true })
  mkdirSync(join(outDir, 'server'), { recursive: true })
  writeFileSync(join(outDir, 'client', '_fyrqo', 'a.js'), 'x')
  writeFileSync(join(outDir, 'server', 'options.json'), '{}')
  writeFileSync(join(outDir, 'server', 'app'), 'binary')
  writeFileSync(join(root, 'app.rs'), '// routes')
  const logs: string[] = []
  await tauri().build({
    root,
    outDir,
    clientDir: join(outDir, 'client'),
    serverEntry: '',
    backend: { runtime: 'rust' },
    rust: { binary: join(outDir, 'server', 'app'), appRs: join(root, 'app.rs') },
    log: (m) => logs.push(m),
  })
  const out = join(outDir, 'tauri')
  expect(readFileSync(join(out, 'fyrqo', 'client', '_fyrqo', 'a.js'), 'utf8')).toBe('x')
  expect(existsSync(join(out, 'fyrqo', 'server', 'options.json'))).toBe(true)
  expect(existsSync(join(out, 'fyrqo', 'server', 'app'))).toBe(false)
  expect(readFileSync(join(out, 'app.rs'), 'utf8')).toBe('// routes')
  expect(existsSync(join(out, 'frontend', 'index.html'))).toBe(true)
  expect(logs.join('\n')).toContain('fyrqo tauri init')
})

test('a build for Android says what its WebView can not do, and no other build does', async () => {
  const before = process.env.TAURI_ENV_PLATFORM
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-tauri-android-'))
  const outDir = join(root, 'dist')
  mkdirSync(join(outDir, 'client'), { recursive: true })
  mkdirSync(join(outDir, 'server'), { recursive: true })
  writeFileSync(join(root, 'app.rs'), '// routes')
  const build = async (platform: string | undefined) => {
    if (platform === undefined) delete process.env.TAURI_ENV_PLATFORM
    else process.env.TAURI_ENV_PLATFORM = platform
    const logs: string[] = []
    await tauri().build({
      root,
      outDir,
      clientDir: join(outDir, 'client'),
      serverEntry: '',
      backend: { runtime: 'rust' },
      rust: { binary: join(outDir, 'server', 'app'), appRs: join(root, 'app.rs') },
      log: (m) => logs.push(m),
    })
    return logs.includes(`tauri: ${TAURI_ANDROID_BODY}`)
  }
  try {
    // Tauri's name for the platform is the last part of the target (`armv7-linux-androideabi`).
    expect(await build('android')).toBe(true)
    expect(await build('androideabi')).toBe(true)
    expect(await build('linux')).toBe(false)
    // Without Tauri: the Android project tells.
    expect(await build(undefined)).toBe(false)
    mkdirSync(join(root, 'src-tauri', 'gen', 'android'), { recursive: true })
    expect(await build(undefined)).toBe(true)
    expect(await build('darwin')).toBe(false)
  } finally {
    if (before === undefined) delete process.env.TAURI_ENV_PLATFORM
    else process.env.TAURI_ENV_PLATFORM = before
  }
})

test('the embedded app is only written to a folder of its own inside outDir', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-tauri-dir-'))
  const outDir = join(root, 'dist')
  mkdirSync(join(outDir, 'client'), { recursive: true })
  mkdirSync(join(outDir, 'server'), { recursive: true })
  mkdirSync(join(root, 'src'))
  writeFileSync(join(root, 'src', 'keep.txt'), 'mine')
  writeFileSync(join(root, 'app.rs'), '// routes')
  for (const dir of ['../src', '..', '.']) {
    const build = tauri({ dir }).build({
      root,
      outDir,
      clientDir: join(outDir, 'client'),
      serverEntry: '',
      backend: { runtime: 'rust' },
      rust: { binary: join(outDir, 'server', 'app'), appRs: join(root, 'app.rs') },
      log: () => {},
    })
    await expect(build).rejects.toThrow(`dir "${dir}" must be a folder inside outDir`)
  }
  expect(existsSync(join(root, 'src', 'keep.txt'))).toBe(true)
  expect(existsSync(join(outDir, 'client'))).toBe(true)
})

test('init writes a valid placeholder icon (Tauri needs one to compile)', async () => {
  const { tauriInit } = await import('../../../src/targets/tauri/init.ts')
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-tauri-init-'))
  const written = tauriInit({ ...base, root, runtime: 'ts' })
  expect(written).toContain(join('src-tauri', 'icons', 'icon.png'))
  const png = readFileSync(join(root, 'src-tauri', 'icons', 'icon.png'))
  expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  expect(png.readUInt32BE(16)).toBe(256)
  const conf = JSON.parse(readFileSync(join(root, 'src-tauri', 'tauri.conf.json'), 'utf8'))
  expect(conf.bundle.icon).toEqual(['icons/icon.png'])
})

test('the placeholder icon is a PNG of a rounded square: clear corners, an opaque middle', async () => {
  const { placeholderIcon } = await import('../../../src/targets/tauri/init.ts')
  const { decodePng } = await import('../../../src/config/raster.ts')
  const image = decodePng(placeholderIcon(64, [1, 2, 3]))
  expect([image.width, image.height]).toEqual([64, 64])
  const at = (x: number, y: number) => [
    ...image.data.subarray((y * 64 + x) * 4, (y * 64 + x) * 4 + 4),
  ]
  expect(at(0, 0)[3]).toBe(0)
  expect(at(32, 32)).toEqual([1, 2, 3, 255])
})

test('a build with the TypeScript runtime is files without a server: the report, the notes and the preview say so', async () => {
  const target = join(import.meta.dir, '../../../src/targets/tauri/index.ts')
  const root = create({
    'fyrqo.config.ts': `import { tauri } from ${JSON.stringify(target)}
export default { portable: false, services: { web: {}, desktop: { adapter: tauri({ dir: 'window' }) } } }
`,
    'src/routes/+page.tsx': `export const revalidate = 60
export const loader = () => ({ made: 'by the build' })
export default function Home({ data }: { data: { made: string } }) {
  return <h1>{data.made}</h1>
}
`,
  })
  const cli = (...args: string[]) =>
    Bun.spawn([process.execPath, join(import.meta.dir, '../../../bin/fyrqo.ts'), ...args], {
      cwd: root,
      stdout: 'pipe',
      stderr: 'pipe',
    })
  const said = async (name: string): Promise<string> => {
    const build = cli('build', name)
    const [out, err] = await Promise.all([
      new Response(build.stdout).text(),
      new Response(build.stderr).text(),
    ])
    if (await build.exited) throw new Error(err)
    return out + err
  }
  const desktop = await said('desktop')
  expect(desktop).toContain('route patterns 1 · static export')
  expect(desktop).toMatch(/^ +static .* HTML +\/$/m)
  expect(desktop).toContain('/: `revalidate` needs a server')
  expect(desktop).not.toContain('SSR')
  expect(await said('web')).toContain('route patterns 1 · server')

  const preview = cli('preview', 'desktop', '--port', '0')
  try {
    let log = ''
    for await (const chunk of preview.stdout) {
      log += new TextDecoder().decode(chunk)
      if (/http:\/\/\S+/.test(log)) break
    }
    expect(log).toContain('(static)')
    const page = await fetch(/http:\/\/\S+/.exec(log)?.[0] ?? '')
    expect(await page.text()).toContain('<h1>by the build</h1>')
  } finally {
    preview.kill()
    await preview.exited
  }
}, 30_000)
