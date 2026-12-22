/**
 * Writes `crates/fyrqo/tests/fixtures/image.json`: `<Image>` props, options and the document's
 * priority flag, with the HTML `@fyrqo/image` renders. The Rust `fyrqo::image` must render the
 * same (`cargo test`); the TS test checks the file is current.
 */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  DEFAULT_IMAGE_OPTIONS,
  type ImageOptions,
  type ImageProps,
  type ImageSource,
  loaderUrl,
  renderImage,
} from '../packages/fyrqo/src/image/index.ts'

const files = (name: string, ext: string, widths: number[]): Record<string, string> =>
  Object.fromEntries(widths.map((w) => [w, `/_fyrqo/img/${name}.3f9a12c0.${w}.${ext}`]))

const W = [640, 960, 1280, 1920, 2560]
const hero: ImageSource = {
  src: '/_fyrqo/img/hero.3f9a12c0.2560.jpg',
  width: 3000,
  height: 2000,
  format: 'jpeg',
  files: {
    avif: files('hero', 'avif', W),
    webp: files('hero', 'webp', W),
    jpeg: files('hero', 'jpg', W),
  },
}
const shot: ImageSource = {
  src: '/_fyrqo/img/shot.3f9a12c0.800.png',
  width: 800,
  height: 600,
  format: 'png',
  files: {
    avif: files('shot', 'avif', [640, 800]),
    webp: files('shot', 'webp', [640, 800]),
    png: files('shot', 'png', [640, 800]),
  },
}
const plain: ImageSource = {
  src: '/_fyrqo/img/plain.3f9a12c0.960.jpg',
  width: 1000,
  height: 750,
  format: 'jpeg',
  files: { jpeg: files('plain', 'jpg', [640, 960, 1000]) },
}
const modern: ImageSource = {
  src: '/_fyrqo/img/modern.3f9a12c0.640.webp',
  width: 640,
  height: 640,
  format: 'webp',
  files: { avif: files('modern', 'avif', [640]), webp: files('modern', 'webp', [640]) },
}
const logo: ImageSource = {
  src: '/_fyrqo/img/logo.3f9a12c0.svg',
  width: 120,
  height: 40,
  format: 'svg',
  files: {},
}
const anim: ImageSource = {
  src: '/_fyrqo/img/anim.3f9a12c0.gif',
  width: 480,
  height: 270,
  format: 'gif',
}

const base = DEFAULT_IMAGE_OPTIONS
const options: Record<string, ImageOptions> = {
  default: base,
  noSizesAuto: { ...base, sizesAuto: false },
  noAuto: { ...base, autoPriority: false },
  densities: { ...base, densities: [1, 1.5, 2], priorityMinWidth: 100 },
  vercel: { ...base, loader: 'vercel', widths: [640, 1280], quality: 80 },
  netlify: { ...base, loader: 'netlify' },
  template: { ...base, loader: 'https://img.example.com/{src}?width={w}&quality={q}' },
  public: { ...base, public: { '/photos/shot.png': shot } },
}

type Case = [name: string, props: ImageProps, options: keyof typeof options, auto: boolean | null]

export const calls: Case[] = [
  [
    'sizes, first large image',
    { src: hero, alt: 'A fjord', sizes: '(min-width: 60rem) 50vw, 100vw' },
    'default',
    true,
  ],
  [
    'sizes, below the first',
    { src: hero, alt: 'A fjord', sizes: '(min-width: 60rem) 50vw, 100vw' },
    'default',
    false,
  ],
  ['no sizes, no width: default sizes', { src: hero, alt: '' }, 'default', false],
  ['fixed width: densities', { src: hero, alt: 'x', width: 300 }, 'default', false],
  ['fixed width, first large', { src: hero, alt: 'x', width: 600 }, 'default', true],
  ['width and height', { src: hero, alt: 'x', width: 300, height: 100 }, 'default', false],
  ['height only', { src: hero, alt: 'x', height: 300 }, 'default', false],
  ['width and sizes', { src: hero, alt: 'x', width: 800, sizes: '50vw' }, 'default', false],
  ['priority', { src: hero, alt: 'x', priority: true }, 'default', false],
  ['priority turns auto off', { src: shot, alt: 'x', priority: true, width: 100 }, 'default', true],
  ['eager', { src: hero, alt: 'x', loading: 'eager' }, 'default', true],
  ['lazy keeps auto', { src: hero, alt: 'x', loading: 'lazy' }, 'default', true],
  ['fetchpriority low', { src: hero, alt: 'x', fetchpriority: 'low' }, 'default', true],
  ['fetchpriority high', { src: hero, alt: 'x', fetchpriority: 'high' }, 'default', false],
  ['small image is not auto', { src: shot, alt: 'Logo', width: 120 }, 'default', true],
  ['png keeps png', { src: shot, alt: 'shot' }, 'default', false],
  ['source format only', { src: plain, alt: 'p' }, 'default', false],
  ['webp source', { src: modern, alt: 'm', sizes: '320px' }, 'default', false],
  ['svg', { src: logo, alt: 'Fyrqo' }, 'default', true],
  ['svg with width', { src: logo, alt: 'Fyrqo', width: 240 }, 'default', true],
  ['gif', { src: anim, alt: 'anim' }, 'default', false],
  ['outside the document state', { src: hero, alt: 'x' }, 'default', null],
  ['auto off by option', { src: hero, alt: 'x' }, 'noAuto', true],
  ['no sizes auto', { src: hero, alt: 'x', sizes: '50vw' }, 'noSizesAuto', false],
  ['densities 1, 1.5, 2', { src: hero, alt: 'x', width: 500 }, 'densities', true],
  ['densities share a file', { src: shot, alt: 'x', width: 300 }, 'densities', false],
  [
    'escaping and attributes',
    { src: hero, alt: 'Tom & "Jerry" <3', id: 'h', class: 'a b', style: 'aspect-ratio:3/2' },
    'default',
    false,
  ],
  [
    'string, no loader',
    { src: 'https://cms.example.com/a.jpg', alt: 'cms', width: 400, height: 300 },
    'default',
    false,
  ],
  ['string, no size', { src: '/plain.jpg', alt: '' }, 'default', true],
  ['vercel sizes', { src: '/uploads/a b.jpg', alt: 'v', sizes: '100vw' }, 'vercel', false],
  [
    'vercel densities',
    { src: 'https://cms.example.com/a.jpg?x=1&y=ü', alt: 'v', width: 400 },
    'vercel',
    false,
  ],
  ['netlify', { src: '/uploads/a.jpg', alt: 'n', width: 300, height: 200 }, 'netlify', true],
  ['template', { src: 'photos/a.jpg', alt: 't' }, 'template', false],
  [
    'cloudflare',
    { src: '/hero a,b.jpg', alt: 'test', loader: 'cloudflare', sizes: '100vw' },
    'default',
    false,
  ],
  ['loader prop', { src: '/a.jpg', alt: 'l', loader: 'netlify', sizes: '50vw' }, 'default', false],
  ['public file', { src: '/photos/shot.png', alt: 'pub' }, 'public', true],
  ['public miss', { src: '/photos/other.png', alt: 'miss' }, 'public', false],
]

export function cases(): unknown[] {
  const markup = calls.map(([name, props, o, auto]) => {
    const state = auto === null ? undefined : { auto }
    const html = renderImage(props, options[o], state)
    return { name, props, options: options[o], auto, html, autoAfter: state ? state.auto : null }
  })
  const urls = (
    [
      ['vercel', '/a.jpg', 640, 75],
      ['cloudflare', 'https://images.example.org/path/a%20b.jpg?x=1&y=2', 640, 75],
      ['netlify', 'https://x.example/ä ö.png?a=1&b=2', 1280, 50],
      ['https://cdn.example/{src}?w={w}&q={q}&w2={w}', 'img/a.jpg', 960, 80],
      ['vercel', "!'()*-._~/:", 1.5, 75],
    ] as const
  ).map(([loader, src, w, q]) => ({ loader, src, w, q, url: loaderUrl(loader, src, w, q) }))
  return [...markup, ...urls]
}

if (import.meta.main) {
  const file = join(import.meta.dir, '..', 'crates', 'fyrqo', 'tests', 'fixtures', 'image.json')
  writeFileSync(file, `${JSON.stringify(cases(), null, 2)}\n`)
  console.log(`wrote ${file}`)
}
