/**
 * App icons from one source image (`icon` in the config): the favicon, the Apple touch icon, the
 * web app manifest's icons, and Tauri's desktop and mobile icons. An SVG is drawn straight at each
 * size; a PNG is reduced from its full size.
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, extname, join, relative, resolve } from 'node:path'
import {
  APPLE_TOUCH_ICON_SIZE,
  APPLE_TOUCH_PADDING,
  EXTENSION_ICON_SIZES,
  FAVICON_SIZES,
  ICON_BACKGROUND,
  ICON_MIN_SOURCE,
  ICONS_PREFIX,
  MASKABLE_PADDING,
  PWA_ICON_SIZES,
  TAURI_ICNS_SIZES,
  TAURI_ICO_SIZES,
  TAURI_ICON_SIZES,
} from '#config/defaults-media'
import { missingPackages } from '#config/packages'
import {
  compose,
  decodePng,
  encodePng,
  fitSize,
  type Image,
  icns,
  ico,
  parseColor,
  resize,
} from '#config/raster'
import { resolveFrom } from './packages.ts'

/** `icon` in fyrqo.config.ts: a path, or a path with settings. */
export interface IconConfig {
  /** The source: an SVG (best: drawn sharp at every size) or a square PNG of at least 512×512. */
  src: string
  /** Hex color behind the icon where it must be opaque (Apple touch icon, maskable and iOS icons). Default white. */
  background?: string
  /** Space around a maskable icon, per side, as a share of its size. Default 0.1 (the safe zone). */
  maskablePadding?: number
  /** Space around the Apple touch icon, per side, as a share of its size. Default 0. */
  appleTouchPadding?: number
  /** URL folder the icons are served from. Default `/icons/` (`favicon.ico` stays at the root, where browsers look). */
  prefix?: string
}

export type ResolvedIcon = Required<IconConfig>

/** An icon of the web app manifest. */
export interface ManifestIcon {
  src: string
  sizes: string
  type: string
  purpose: 'any' | 'maskable'
}

/** A URL folder without its slashes: `/icons/` → `icons`. */
const folder = (prefix: string): string => prefix.replace(/^\/+|\/+$/g, '')

/** The config's `icon`, with defaults and the path made absolute. */
export function resolveIcon(
  icon: string | IconConfig | undefined,
  root: string,
): ResolvedIcon | undefined {
  if (icon === undefined) return undefined
  const o = typeof icon === 'string' ? { src: icon } : icon
  return {
    src: resolve(root, o.src),
    background: o.background ?? ICON_BACKGROUND,
    maskablePadding: o.maskablePadding ?? MASKABLE_PADDING,
    appleTouchPadding: o.appleTouchPadding ?? APPLE_TOUCH_PADDING,
    // Always `/folder/`, however it was written.
    prefix: `/${folder(o.prefix ?? ICONS_PREFIX)}/`,
  }
}

type Draw = (box: number) => Promise<Image>

/** The part of resvg (`@resvg/resvg-wasm`, installed by the app) that Fyrqo uses. */
export interface Resvg {
  initWasm(wasm: Uint8Array): Promise<void>
  Resvg: new (
    svg: string,
    options?: { fitTo: { mode: 'original' } | { mode: 'width' | 'height'; value: number } },
  ) => {
    readonly width: number
    readonly height: number
    render(): { asPng(): Uint8Array; free(): void }
    free(): void
  }
}

const isResvg = (mod: unknown): mod is Resvg =>
  typeof mod === 'object' &&
  mod !== null &&
  typeof Reflect.get(mod, 'initWasm') === 'function' &&
  typeof Reflect.get(mod, 'Resvg') === 'function'

let resvg: Promise<Resvg> | undefined

/**
 * resvg from the app at `root`, compiled once per process (also used by the preview images, `og.ts`). Throws the
 * install command of `feature` when it is not installed.
 */
export async function loadResvg(root: string, feature: 'icons' | 'og'): Promise<Resvg> {
  const entry = resolveFrom(root, '@resvg/resvg-wasm')
  const wasm = resolveFrom(root, '@resvg/resvg-wasm/index_bg.wasm')
  if (!entry || !wasm) throw new Error(missingPackages(feature, ['@resvg/resvg-wasm']))
  resvg ??= (async () => {
    const mod: unknown = await import(entry)
    if (!isResvg(mod)) throw new Error(`${entry} is not resvg's module`)
    await mod.initWasm(readFileSync(wasm))
    return mod
  })()
  return resvg
}

/** Release both WASM allocations per PNG, even when rendering or encoding fails. */
export function renderPng(renderer: InstanceType<Resvg['Resvg']>): Uint8Array {
  try {
    const image = renderer.render()
    try {
      return image.asPng()
    } finally {
      image.free()
    }
  } finally {
    renderer.free()
  }
}

/** A function that draws the source to fit inside a `box × box` square, keeping its proportions. */
async function source(icon: ResolvedIcon, root: string): Promise<Draw> {
  if (!existsSync(icon.src)) throw new Error(`icon: ${icon.src} not found`)
  const ext = extname(icon.src).toLowerCase()
  if (ext === '.svg') {
    const { Resvg } = await loadResvg(root, 'icons')
    const svg = readFileSync(icon.src, 'utf8')
    const natural = new Resvg(svg)
    const { width, height } = natural
    natural.free()
    return async (box) => {
      const [w, h] = fitSize(width, height, box)
      const r = new Resvg(svg, {
        fitTo: w >= h ? { mode: 'width', value: w } : { mode: 'height', value: h },
      })
      return decodePng(renderPng(r))
    }
  }
  if (ext === '.png') {
    const image = decodePng(new Uint8Array(readFileSync(icon.src)))
    if (Math.max(image.width, image.height) < ICON_MIN_SOURCE)
      throw new Error(
        `icon: ${relative(process.cwd(), icon.src)} is ${image.width}×${image.height}; use an SVG or a PNG of at least ${ICON_MIN_SOURCE}×${ICON_MIN_SOURCE}`,
      )
    return async (box) => {
      const [w, h] = fitSize(image.width, image.height, box)
      return w === image.width && h === image.height ? image : resize(image, w, h)
    }
  }
  throw new Error(`icon: use an .svg or a .png file, not ${ext || 'a file without an extension'}`)
}

/** A `size` square PNG: the source with `padding` per side, over `background`. */
async function square(
  draw: Draw,
  size: number,
  padding: number,
  background: string,
): Promise<Uint8Array> {
  const inner = Math.max(1, size - 2 * Math.round(size * padding))
  return encodePng(compose(await draw(inner), size, parseColor(background)))
}

/** The web icons by their path under the client dir. */
async function webFiles(icon: ResolvedIcon, root: string): Promise<Record<string, Uint8Array>> {
  const draw = await source(icon, root)
  const files: Record<string, Uint8Array> = {}
  const prefix = folder(icon.prefix)
  const favicons = await Promise.all(
    FAVICON_SIZES.map(async (size) => ({ size, png: await square(draw, size, 0, 'transparent') })),
  )
  files['favicon.ico'] = ico(favicons)
  if (extname(icon.src).toLowerCase() === '.svg')
    files[`${prefix}/icon.svg`] = readFileSync(icon.src)
  files[`${prefix}/apple-touch-icon.png`] = await square(
    draw,
    APPLE_TOUCH_ICON_SIZE,
    icon.appleTouchPadding,
    icon.background,
  )
  for (const size of PWA_ICON_SIZES) {
    files[`${prefix}/icon-${size}.png`] = await square(draw, size, 0, 'transparent')
    files[`${prefix}/icon-${size}-maskable.png`] = await square(
      draw,
      size,
      icon.maskablePadding,
      icon.background,
    )
  }
  return files
}

/** What the web icons add to the page head and the manifest. */
export interface WebIcons {
  /** `<link>` tags for `<head>`. */
  head: string
  /** The manifest's `icons`. */
  manifest: ManifestIcon[]
}

/**
 * Writes the web icons into `clientDir` (made once per source and settings, kept in `cacheDir`),
 * and returns the tags and manifest entries for them. An SVG is drawn with resvg, from the app at `root`.
 */
export async function webIcons(
  icon: ResolvedIcon,
  clientDir: string,
  cacheDir: string,
  root: string,
): Promise<WebIcons> {
  const key = Bun.hash(
    JSON.stringify([icon, FAVICON_SIZES, APPLE_TOUCH_ICON_SIZE, PWA_ICON_SIZES]) +
      Bun.hash(readFileSync(icon.src)).toString(36),
  ).toString(36)
  const cached = join(cacheDir, key)
  if (!existsSync(cached)) {
    const temp = `${cached}.${process.pid}.tmp`
    for (const [path, bytes] of Object.entries(await webFiles(icon, root))) {
      mkdirSync(dirname(join(temp, path)), { recursive: true })
      writeFileSync(join(temp, path), bytes)
    }
    // Other cached sets are older sources: only the current one is kept (sets still being
    // written, by this or another build, are left alone).
    for (const old of readdirSync(cacheDir).filter((f) => !f.endsWith('.tmp')))
      rmSync(join(cacheDir, old), { recursive: true, force: true })
    mkdirSync(cacheDir, { recursive: true })
    renameSync(temp, cached)
  }
  cpSync(cached, clientDir, { recursive: true })
  const svg = existsSync(join(cached, folder(icon.prefix), 'icon.svg'))
  const head = [
    '<link rel="icon" href="/favicon.ico" sizes="32x32">',
    ...(svg ? [`<link rel="icon" href="${icon.prefix}icon.svg" type="image/svg+xml">`] : []),
    `<link rel="apple-touch-icon" href="${icon.prefix}apple-touch-icon.png">`,
  ].join('')
  const manifest = PWA_ICON_SIZES.flatMap((size) => [
    {
      src: `${icon.prefix}icon-${size}.png`,
      sizes: `${size}x${size}`,
      type: 'image/png',
      purpose: 'any' as const,
    },
    {
      src: `${icon.prefix}icon-${size}-maskable.png`,
      sizes: `${size}x${size}`,
      type: 'image/png',
      purpose: 'maskable' as const,
    },
  ])
  return { head, manifest }
}

/** A browser extension's icons in `dir`: transparent PNGs, `icon-<size>.png`. Returns the names by size. */
export async function extensionIcons(
  icon: ResolvedIcon,
  dir: string,
  root: string,
): Promise<Record<string, string>> {
  const draw = await source(icon, root)
  mkdirSync(dir, { recursive: true })
  const names: Record<string, string> = {}
  for (const size of EXTENSION_ICON_SIZES) {
    names[size] = `icon-${size}.png`
    writeFileSync(join(dir, `icon-${size}.png`), await square(draw, size, 0, 'transparent'))
  }
  return names
}

/** The icon files `tauri.conf.json` lists (Tauri's own default set). */
export const TAURI_BUNDLE_ICONS = [
  'icons/32x32.png',
  'icons/128x128.png',
  'icons/128x128@2x.png',
  'icons/icon.icns',
  'icons/icon.ico',
]

/** PNG size of an existing file (its IHDR), to replace a mobile icon at the size the project uses. */
function pngSize(file: string): number | undefined {
  const b = readFileSync(file)
  return b.length >= 24 && b.toString('ascii', 12, 16) === 'IHDR' ? b.readUInt32BE(16) : undefined
}

/**
 * Tauri's icons in `src-tauri/icons` (desktop: PNGs, `icon.ico`, `icon.icns`), and the Android and
 * iOS icons of projects made by `tauri android init` / `tauri ios init`, at the sizes those
 * projects list. Returns the files written, relative to `root`.
 */
export async function tauriIcons(
  icon: ResolvedIcon,
  tauriDir: string,
  root: string,
): Promise<string[]> {
  const draw = await source(icon, root)
  const written: string[] = []
  const write = (file: string, bytes: Uint8Array): void => {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, bytes)
    written.push(relative(root, file))
  }
  const png = (size: number, padding = 0, background = 'transparent'): Promise<Uint8Array> =>
    square(draw, size, padding, background)
  const icons = join(tauriDir, 'icons')
  const [s32, s128, s256, s512] = TAURI_ICON_SIZES
  if (s32) write(join(icons, '32x32.png'), await png(s32))
  if (s128) write(join(icons, '128x128.png'), await png(s128))
  if (s256) write(join(icons, '128x128@2x.png'), await png(s256))
  if (s512) write(join(icons, 'icon.png'), await png(s512))
  const set = async (sizes: readonly number[]): Promise<{ size: number; png: Uint8Array }[]> =>
    Promise.all(sizes.map(async (size) => ({ size, png: await png(size) })))
  write(join(icons, 'icon.ico'), ico(await set(TAURI_ICO_SIZES)))
  write(join(icons, 'icon.icns'), icns(await set(TAURI_ICNS_SIZES)))
  // Android: every launcher PNG the project has, at its own size. The adaptive foreground keeps
  // its content in the middle 66 of 108 dp.
  const res = join(tauriDir, 'gen', 'android', 'app', 'src', 'main', 'res')
  if (existsSync(res))
    for (const dir of readdirSync(res).filter((d) => d.startsWith('mipmap-')))
      for (const f of readdirSync(join(res, dir)).filter((f) => /^ic_launcher.*\.png$/.test(f))) {
        const size = pngSize(join(res, dir, f))
        if (!size) continue
        write(
          join(res, dir, f),
          f.includes('foreground') ? await png(size, (1 - 66 / 108) / 2) : await png(size),
        )
      }
  // iOS: the sizes the asset catalog lists. App Store icons may not be transparent.
  const appIconSet = join(tauriDir, 'gen', 'apple', 'Assets.xcassets', 'AppIcon.appiconset')
  const contents = join(appIconSet, 'Contents.json')
  if (existsSync(contents)) {
    const json = JSON.parse(readFileSync(contents, 'utf8')) as {
      images?: { filename?: string; size?: string; scale?: string }[]
    }
    for (const image of json.images ?? []) {
      if (!image.filename || !image.size) continue
      const points = Number.parseFloat(image.size)
      const scale = Number.parseFloat(image.scale ?? '1x') || 1
      write(
        join(appIconSet, image.filename),
        await png(Math.round(points * scale), 0, icon.background),
      )
    }
  }
  // A project from `fyrqo tauri init` lists its placeholder only: list the full set.
  const conf = join(tauriDir, 'tauri.conf.json')
  if (existsSync(conf)) {
    const text = readFileSync(conf, 'utf8')
    const json = JSON.parse(text) as { bundle?: { icon?: string[] } }
    if (json.bundle && JSON.stringify(json.bundle.icon) === JSON.stringify(['icons/icon.png'])) {
      json.bundle.icon = TAURI_BUNDLE_ICONS
      writeFileSync(conf, `${JSON.stringify(json, null, 2)}\n`)
      written.push(relative(root, conf))
    }
  }
  return written
}
