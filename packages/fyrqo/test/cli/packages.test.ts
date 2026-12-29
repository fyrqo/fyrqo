/**
 * The packages of external tools and optional features are the app's own (RFC 0013). Each feature fails with the
 * exact command that installs them, the one its docs give.
 */
import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { jsquash } from '../../src/cli/images/codecs.ts'
import { packageName, requirePackages, resolveFrom } from '../../src/cli/packages.ts'
import {
  FEATURE_PACKAGES,
  installCommand,
  isFeature,
  missingPackages,
} from '../../src/config/packages.ts'

const app = (): string => mkdtempSync(join(tmpdir(), 'fyrqo-packages-'))
const docs = join(import.meta.dir, '..', '..', '..', '..', 'docs', 'guide')

test('each feature names the exact install command and its docs', () => {
  expect(missingPackages('images', ['@jsquash/avif'])).toBe(
    '`<Image>` needs the image codecs, which the app installs itself: `bun add -d @jsquash/avif @jsquash/jpeg @jsquash/oxipng @jsquash/png @jsquash/resize @jsquash/webp` (https://www.fyrqo.com/docs/images#install). Not installed: @jsquash/avif.',
  )
  expect(missingPackages('icons', ['@resvg/resvg-wasm'])).toBe(
    'Drawing app icons from an SVG needs resvg, which the app installs itself: `bun add -d @resvg/resvg-wasm` (https://www.fyrqo.com/docs/pwa#install). Not installed: @resvg/resvg-wasm.',
  )
  expect(missingPackages('og', ['satori', '@resvg/resvg-wasm'])).toBe(
    'Drawing link preview images (`og`) needs satori, resvg and the Inter font, which the app installs itself: `bun add -d satori @resvg/resvg-wasm @fontsource/inter` (https://www.fyrqo.com/docs/head-seo#link-preview-images). Not installed: satori, @resvg/resvg-wasm.',
  )
  expect(missingPackages('cloudflare', ['wrangler'])).toBe(
    'The Cloudflare adapter needs Wrangler and the Workers types, which the app installs itself: `bun add -d wrangler @cloudflare/workers-types` (https://www.fyrqo.com/docs/cloudflare#setup). Not installed: wrangler.',
  )
  expect(missingPackages('tauri', ['@tauri-apps/api'])).toBe(
    "`fyrqo/tauri/client` needs Tauri's JavaScript API, which the app installs itself: `bun add -d @tauri-apps/api` (https://www.fyrqo.com/docs/apps#install). Not installed: @tauri-apps/api.",
  )
})

test('the docs show the same command, on the page the error links to', () => {
  for (const feature of Object.keys(FEATURE_PACKAGES).filter(isFeature)) {
    const page = FEATURE_PACKAGES[feature].docs.split('#')[0]
    expect(readFileSync(join(docs, `${page}.md`), 'utf8'), feature).toContain(
      installCommand(feature),
    )
  }
})

test('fyrqo add knows the five features, and nothing else by those means', () => {
  expect(Object.keys(FEATURE_PACKAGES).filter(isFeature)).toEqual([
    'images',
    'icons',
    'og',
    'cloudflare',
    'tauri',
  ])
  for (const name of ['zod', 'crate:argon2', 'toString', 'constructor'])
    expect(isFeature(name)).toBe(false)
})

test('requirePackages: a missing package throws the feature command', () => {
  const root = app()
  // Installed in this workspace (fyrqo's dev dependencies), found from any app root.
  expect(() => requirePackages(root, 'images')).not.toThrow()
  expect(() => requirePackages(root, 'og')).not.toThrow()
  expect(() => requirePackages(root, 'icons', ['@resvg/resvg-wasm/index_bg.wasm'])).not.toThrow()
  expect(() =>
    requirePackages(root, 'tauri', ['@tauri-apps/api', 'fyrqo-no-such-package']),
  ).toThrow(missingPackages('tauri', ['fyrqo-no-such-package']))
})

test('requirePackages: a file that an installed package lacks is named, with the one it has instead', () => {
  const root = app()
  const files = join(root, 'node_modules', '@fontsource', 'inter', 'files')
  mkdirSync(files, { recursive: true })
  writeFileSync(
    join(files, '..', 'package.json'),
    JSON.stringify({ name: '@fontsource/inter', version: '6.0.1' }),
  )
  writeFileSync(join(files, 'inter-latin-400-normal.woff2'), '')
  const font = (file: string) => () =>
    requirePackages(root, 'og', ['satori', `@fontsource/inter/files/${file}`])
  expect(font('inter-latin-400-normal.woff2')).not.toThrow()
  expect(font('inter-latin-400-normal.woff')).toThrow(
    '@fontsource/inter is installed, but has no file `files/inter-latin-400-normal.woff` in version 6.0.1. It has `@fontsource/inter/files/inter-latin-400-normal.woff2`.',
  )
  expect(font('inter-klingon-400-normal.woff')).toThrow(/in version 6\.0\.1\.$/)
  // A package that nobody installed comes first: its command brings the file too.
  expect(() =>
    requirePackages(root, 'og', ['fyrqo-no-such-package', '@fontsource/inter/files/a.woff']),
  ).toThrow(missingPackages('og', ['fyrqo-no-such-package']))
})

test('resolveFrom finds a package of the app, and nothing for one nobody installed', () => {
  expect(resolveFrom(app(), 'satori')).toContain('satori')
  expect(resolveFrom(app(), 'fyrqo-no-such-package')).toBeUndefined()
  expect(packageName('@fontsource/inter/files/a.woff')).toBe('@fontsource/inter')
  expect(packageName('satori/standalone')).toBe('satori')
})

test('<Image>: a missing codec package fails with the images command', () => {
  expect(() => jsquash(app(), ['@jsquash/avif', '@jsquash/no-such-codec'])).toThrow(
    missingPackages('images', ['@jsquash/no-such-codec']),
  )
  // Found: its version is part of the cache key, read from the installed package. So is a number for the steps.
  expect(jsquash(app()).version).toMatch(
    /^\d+,@jsquash\/avif@\d+\.\d+\.\d+,@jsquash\/webp@[\d.]+,@jsquash\/jpeg@[\d.]+,@jsquash\/png@[\d.]+,@jsquash\/oxipng@[\d.]+,@jsquash\/resize@[\d.]+$/,
  )
})
