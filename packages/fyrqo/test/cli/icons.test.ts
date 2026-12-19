import { expect, setDefaultTimeout, test } from 'bun:test'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  renderPng,
  resolveIcon,
  TAURI_BUNDLE_ICONS,
  tauriIcons,
  webIcons,
} from '../../src/cli/icons.ts'
import { mergeHead, registerScript, resolvePwa, writePwa } from '../../src/cli/pwa.ts'
import { decodePng, encodePng } from '../../src/config/raster.ts'

test('SVG rendering releases each WASM allocation once on success or failure', () => {
  for (const failure of ['', 'render', 'encode']) {
    const released: string[] = []
    const png = new Uint8Array([1, 2, 3])
    const draw = () =>
      renderPng({
        width: 1,
        height: 1,
        render() {
          if (failure === 'render') throw new Error('render')
          return {
            asPng() {
              if (failure === 'encode') throw new Error('encode')
              return png
            },
            free() {
              released.push('image')
            },
          }
        },
        free() {
          released.push('renderer')
        },
      })
    if (failure) expect(draw).toThrow(failure)
    else expect(draw()).toEqual(png)
    expect(released).toEqual(failure === 'render' ? ['renderer'] : ['image', 'renderer'])
  }
})

// Encoding images is CPU-heavy: under a loaded preflight one test took 6.8 s, past Bun's 5 s default.
setDefaultTimeout(60_000)

const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"><rect width="100" height="50" fill="#ff5a1f"/></svg>'

function project(): { root: string; client: string; cache: string } {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-icons-'))
  writeFileSync(join(root, 'icon.svg'), SVG)
  const client = join(root, 'client')
  mkdirSync(client)
  return { root, client, cache: join(root, '.cache') }
}

const png = (file: string): ReturnType<typeof decodePng> =>
  decodePng(new Uint8Array(readFileSync(file)))
const pixel = (file: string, x: number, y: number): number[] => {
  const image = png(file)
  return [...image.data.slice((y * image.width + x) * 4, (y * image.width + x) * 4 + 4)]
}

test('web icons from an SVG: favicon, Apple touch, manifest (any and maskable), cached by source', async () => {
  const { root, client, cache } = project()
  const icon = resolveIcon({ src: 'icon.svg', background: '#000000' }, root)
  if (!icon) throw new Error('no icon')
  const out = await webIcons(icon, client, cache, root)
  expect(out.head).toBe(
    '<link rel="icon" href="/favicon.ico" sizes="32x32"><link rel="icon" href="/icons/icon.svg" type="image/svg+xml"><link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">',
  )
  expect(out.manifest.map((i) => `${i.src} ${i.sizes} ${i.purpose}`)).toEqual([
    '/icons/icon-192.png 192x192 any',
    '/icons/icon-192-maskable.png 192x192 maskable',
    '/icons/icon-512.png 512x512 any',
    '/icons/icon-512-maskable.png 512x512 maskable',
  ])
  const ico = readFileSync(join(client, 'favicon.ico'))
  expect(ico.readUInt16LE(4)).toBe(3)
  expect(png(join(client, 'icons/icon-512.png')).width).toBe(512)
  // A 2:1 logo: transparent above and below in the plain icon…
  expect(pixel(join(client, 'icons/icon-192.png'), 96, 2)[3]).toBe(0)
  expect(pixel(join(client, 'icons/icon-192.png'), 96, 96)).toEqual([255, 90, 31, 255])
  // …on the background where it must be opaque, with the maskable one padded into the safe zone.
  expect(pixel(join(client, 'icons/apple-touch-icon.png'), 90, 2)).toEqual([0, 0, 0, 255])
  expect(pixel(join(client, 'icons/icon-192-maskable.png'), 5, 96)).toEqual([0, 0, 0, 255])
  expect(pixel(join(client, 'icons/icon-192-maskable.png'), 30, 96)).toEqual([255, 90, 31, 255])
  expect(readFileSync(join(client, 'icons/icon.svg'), 'utf8')).toBe(SVG)
  // A second build reuses the cached set; a new source replaces it.
  expect(readdirSync(cache)).toHaveLength(1)
  const first = readdirSync(cache)[0]
  await webIcons(icon, client, cache, root)
  expect(readdirSync(cache)).toEqual([first ?? ''])
  writeFileSync(join(root, 'icon.svg'), SVG.replace('#ff5a1f', '#00ff00'))
  await webIcons(icon, client, cache, root)
  expect(readdirSync(cache)).toHaveLength(1)
  expect(readdirSync(cache)[0]).not.toBe(first)
  expect(pixel(join(client, 'icons/icon-192.png'), 96, 96)).toEqual([0, 255, 0, 255])
  rmSync(root, { recursive: true })
})

test('a PNG source must be large enough; other files are refused', async () => {
  const { root, client, cache } = project()
  writeFileSync(
    join(root, 'small.png'),
    encodePng({ width: 64, height: 64, data: new Uint8Array(64 * 64 * 4) }),
  )
  writeFileSync(join(root, 'icon.gif'), 'GIF89a')
  const small = resolveIcon('small.png', root)
  const gif = resolveIcon('icon.gif', root)
  if (!small || !gif) throw new Error('no icon')
  expect(webIcons(small, client, cache, root)).rejects.toThrow('at least 512×512')
  expect(webIcons(gif, client, cache, root)).rejects.toThrow('.svg or a .png')
  rmSync(root, { recursive: true })
})

test('Tauri icons: desktop set, iOS at the catalog sizes (opaque), Android at its own sizes; the placeholder list is replaced', async () => {
  const { root } = project()
  const tauri = join(root, 'src-tauri')
  mkdirSync(tauri)
  writeFileSync(
    join(tauri, 'tauri.conf.json'),
    JSON.stringify({ bundle: { icon: ['icons/icon.png'] } }),
  )
  const ios = join(tauri, 'gen/apple/Assets.xcassets/AppIcon.appiconset')
  mkdirSync(ios, { recursive: true })
  writeFileSync(
    join(ios, 'Contents.json'),
    JSON.stringify({ images: [{ filename: 'AppIcon-20x20@3x.png', size: '20x20', scale: '3x' }] }),
  )
  const mipmap = join(tauri, 'gen/android/app/src/main/res/mipmap-hdpi')
  mkdirSync(mipmap, { recursive: true })
  const blank = (n: number): Uint8Array =>
    encodePng({ width: n, height: n, data: new Uint8Array(n * n * 4) })
  writeFileSync(join(mipmap, 'ic_launcher.png'), blank(72))
  writeFileSync(join(mipmap, 'ic_launcher_foreground.png'), blank(162))
  const icon = resolveIcon('icon.svg', root)
  if (!icon) throw new Error('no icon')
  const written = await tauriIcons(icon, tauri, root)
  for (const f of [
    '32x32.png',
    '128x128.png',
    '128x128@2x.png',
    'icon.png',
    'icon.ico',
    'icon.icns',
  ])
    expect(existsSync(join(tauri, 'icons', f))).toBe(true)
  expect(png(join(tauri, 'icons/128x128@2x.png')).width).toBe(256)
  expect(png(join(ios, 'AppIcon-20x20@3x.png')).width).toBe(60)
  expect(pixel(join(ios, 'AppIcon-20x20@3x.png'), 30, 1)).toEqual([255, 255, 255, 255])
  expect(png(join(mipmap, 'ic_launcher.png')).width).toBe(72)
  // The adaptive foreground keeps its content in the middle 66 of 108.
  expect(pixel(join(mipmap, 'ic_launcher_foreground.png'), 25, 81)[3]).toBe(0)
  expect(pixel(join(mipmap, 'ic_launcher_foreground.png'), 81, 81)[3]).toBe(255)
  expect(JSON.parse(readFileSync(join(tauri, 'tauri.conf.json'), 'utf8')).bundle.icon).toEqual(
    TAURI_BUNDLE_ICONS,
  )
  expect(written).toContain('src-tauri/tauri.conf.json')
  rmSync(root, { recursive: true })
})

test('pwa: manifest from the config, a service worker listing the build files, one registration script', () => {
  expect(() => resolvePwa(true, {})).toThrow('set `name`')
  expect(resolvePwa(false, { name: 'x' })).toBeUndefined()
  const pwa = resolvePwa(
    {
      shortName: 'Notes',
      themeColor: '#0b0b0f',
      offline: { fallback: '/offline' },
      manifest: { orientation: 'portrait' },
    },
    { name: 'notes-app', lang: 'en' },
  )
  if (!pwa) throw new Error('no pwa')
  expect(pwa.manifest).toEqual({
    id: '/',
    name: 'notes-app',
    short_name: 'Notes',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    theme_color: '#0b0b0f',
    lang: 'en',
    orientation: 'portrait',
  })
  const client = mkdtempSync(join(tmpdir(), 'fyrqo-pwa-'))
  mkdirSync(join(client, '_fyrqo'))
  writeFileSync(join(client, '_fyrqo', 'island-abc.js'), '')
  writeFileSync(join(client, '_fyrqo', 'island-abc.js.map'), '')
  const icons = [
    { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' as const },
  ]
  const head = writePwa(pwa, icons, client, false)
  expect(head).toBe(
    `<link rel="manifest" href="/manifest.webmanifest"><meta name="theme-color" content="#0b0b0f">${registerScript('/sw.js', '/')}`,
  )
  expect(JSON.parse(readFileSync(join(client, 'manifest.webmanifest'), 'utf8')).icons).toEqual(
    icons,
  )
  const sw = readFileSync(join(client, 'sw.js'), 'utf8')
  // Pages only: the build files they load are found at install, not the whole build.
  expect(sw).toContain('const PRECACHE = ["/","/offline"]')
  expect(sw).toContain('const FALLBACK = "/offline"')
  expect(sw).toMatch(/const CACHE = "fyrqo-[0-9a-z]+"/)
  // It is valid script.
  expect(() => new Function(sw)).not.toThrow()
  // A new build (other files) gets a new cache.
  writeFileSync(join(client, '_fyrqo', 'island-def.js'), '')
  writePwa(pwa, icons, client, false)
  const cacheOf = (text: string) => /const CACHE = "([^"]+)"/.exec(text)?.[1]
  expect(cacheOf(readFileSync(join(client, 'sw.js'), 'utf8'))).not.toBe(cacheOf(sw))
  // So does a worker with other rules (a Fyrqo that keeps less): its code is part of the name, not the files alone.
  const files = [['/_fyrqo/island-abc.js'], ['/', '/offline'], '/offline']
  expect(cacheOf(sw)).not.toBe(`fyrqo-${Bun.hash(JSON.stringify(files)).toString(36)}`)
  // Dev: the manifest, but no worker.
  rmSync(join(client, 'sw.js'))
  expect(writePwa(pwa, icons, client, true)).not.toContain('<script>')
  expect(existsSync(join(client, 'sw.js'))).toBe(false)
  rmSync(client, { recursive: true })
})

test("generated head tags give way to the app's own", () => {
  const generated =
    '<link rel="icon" href="/favicon.ico"><link rel="apple-touch-icon" href="/a.png"><link rel="manifest" href="/m"><meta name="theme-color" content="#000"><script>x</script>'
  expect(mergeHead('<link rel="icon" href="/mine.svg">', generated)).toBe(
    '<link rel="icon" href="/mine.svg"><link rel="apple-touch-icon" href="/a.png"><link rel="manifest" href="/m"><meta name="theme-color" content="#000"><script>x</script>',
  )
  expect(mergeHead('', generated)).toBe(generated)
})

test('`icon.prefix` names the folder the icons are served from; favicon.ico stays at the root', async () => {
  const { root, client, cache } = project()
  // However it is written (`brand/icons`, `/brand/icons/`), it is one folder.
  expect(resolveIcon({ src: 'icon.svg', prefix: 'brand/icons' }, root)?.prefix).toBe(
    '/brand/icons/',
  )
  const icon = resolveIcon({ src: 'icon.svg', prefix: '/brand/icons/' }, root)
  if (!icon) throw new Error('no icon')
  const out = await webIcons(icon, client, cache, root)
  expect(out.head).toBe(
    '<link rel="icon" href="/favicon.ico" sizes="32x32"><link rel="icon" href="/brand/icons/icon.svg" type="image/svg+xml"><link rel="apple-touch-icon" href="/brand/icons/apple-touch-icon.png">',
  )
  expect(out.manifest.map((i) => i.src)).toEqual([
    '/brand/icons/icon-192.png',
    '/brand/icons/icon-192-maskable.png',
    '/brand/icons/icon-512.png',
    '/brand/icons/icon-512-maskable.png',
  ])
  expect(existsSync(join(client, 'favicon.ico'))).toBe(true)
  expect(existsSync(join(client, 'brand', 'icons', 'icon-512.png'))).toBe(true)
  expect(existsSync(join(client, 'icons'))).toBe(false)
})
