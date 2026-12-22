import { describe, expect, test } from 'bun:test'
import {
  DEFAULT_IMAGE_OPTIONS,
  type ImageSource,
  imageHtml,
  imageMarkup,
  imageOptions,
  loaderUrl,
  renderImage,
} from '../../src/image/index.ts'

const photo: ImageSource = {
  src: '/_fyrqo/img/p.h.1000.jpg',
  width: 1000,
  height: 500,
  format: 'jpeg',
  files: {
    avif: { 640: '/_fyrqo/img/p.h.640.avif', 1000: '/_fyrqo/img/p.h.1000.avif' },
    webp: { 640: '/_fyrqo/img/p.h.640.webp', 1000: '/_fyrqo/img/p.h.1000.webp' },
    jpeg: { 640: '/_fyrqo/img/p.h.640.jpg', 1000: '/_fyrqo/img/p.h.1000.jpg' },
  },
}

describe('imageMarkup', () => {
  test('one <source> per modern format, in order, then the <img> in the source format', () => {
    const m = imageMarkup({ src: photo, alt: 'A' })
    expect(m.sources.map((s) => s.type)).toEqual(['image/avif', 'image/webp'])
    expect(m.img).toEqual({
      src: '/_fyrqo/img/p.h.1000.jpg',
      srcset: '/_fyrqo/img/p.h.640.jpg 640w, /_fyrqo/img/p.h.1000.jpg 1000w',
      sizes: 'auto, 100vw',
      width: 1000,
      height: 500,
      alt: 'A',
      loading: 'lazy',
      decoding: 'async',
    })
  })

  test('width/height: the display size, the missing one from the aspect ratio', () => {
    expect(imageMarkup({ src: photo, alt: '', width: 333 }).img).toMatchObject({
      width: 333,
      height: 167,
    })
    expect(imageMarkup({ src: photo, alt: '', height: 100 }).img).toMatchObject({
      width: 200,
      height: 100,
    })
  })

  test('a display width without sizes uses densities, never above the largest file', () => {
    const m = imageMarkup({ src: photo, alt: '', width: 600 })
    expect(m.img.srcset).toBe('/_fyrqo/img/p.h.640.jpg 1x, /_fyrqo/img/p.h.1000.jpg 2x')
    expect(m.img.src).toBe('/_fyrqo/img/p.h.640.jpg')
    expect(m.img.sizes).toBeUndefined()
  })

  test('the automatic priority: first large image only, and never with loading or fetchpriority', () => {
    const state = { auto: true }
    expect(imageMarkup({ src: photo, alt: '', width: 100 }, undefined, state).img.loading).toBe(
      'lazy',
    )
    expect(state.auto).toBe(true)
    expect(
      imageMarkup({ src: photo, alt: '', loading: 'lazy' }, undefined, state).img.loading,
    ).toBe('lazy')
    const hero = imageMarkup({ src: photo, alt: '' }, undefined, state)
    expect(hero.img.fetchpriority).toBe('high')
    expect(hero.img.loading).toBeUndefined()
    expect(hero.img.decoding).toBeUndefined()
    expect(hero.img.sizes).toBe('100vw')
    expect(state.auto).toBe(false)
    expect(imageMarkup({ src: photo, alt: '' }, undefined, state).img.loading).toBe('lazy')
    // Off by option, and outside a document (islands in the browser).
    expect(
      imageMarkup(
        { src: photo, alt: '' },
        { ...DEFAULT_IMAGE_OPTIONS, autoPriority: false },
        {
          auto: true,
        },
      ).img.fetchpriority,
    ).toBeUndefined()
    expect(imageMarkup({ src: photo, alt: '' }).img.fetchpriority).toBeUndefined()
  })

  test('formats: [] gives a bare <img>; SVG never has a srcset', () => {
    const jpegOnly: ImageSource = { ...photo, files: { jpeg: photo.files?.jpeg ?? {} } }
    expect(renderImage({ src: jpegOnly, alt: '' })).toStartWith('<img src=')
    expect(
      renderImage({
        src: { src: '/l.svg', width: 10, height: 5, format: 'svg', files: {} },
        alt: 'L',
      }),
    ).toBe('<img src="/l.svg" width="10" height="5" alt="L" loading="lazy" decoding="async">')
  })

  test('string sources: a public file, a loader, or a plain <img>', () => {
    const o = { ...DEFAULT_IMAGE_OPTIONS, public: { '/a.jpg': photo } }
    expect(imageMarkup({ src: '/a.jpg', alt: '' }, o).sources).toHaveLength(2)
    expect(renderImage({ src: '/b.jpg', alt: 'b' }, o)).toBe(
      '<img src="/b.jpg" alt="b" loading="lazy" decoding="async">',
    )
    const v = imageMarkup({ src: '/b.jpg', alt: '', loader: 'vercel', sizes: '50vw' }, o)
    expect(v.sources).toEqual([])
    expect(String(v.img.srcset).split(', ')).toHaveLength(5)
    expect(v.img.src).toBe('/_vercel/image?url=%2Fb.jpg&w=2560&q=75')
  })

  test('HTML: fixed attribute order, escaped values', () => {
    const html = imageHtml(imageMarkup({ src: '/x.jpg', alt: '"<&>\'', class: 'c', id: 'i' }))
    expect(html).toBe(
      '<img src="/x.jpg" alt="&quot;&lt;&amp;&gt;&#39;" id="i" class="c" loading="lazy" decoding="async">',
    )
  })
})

test('loaderUrl', () => {
  expect(loaderUrl('cloudflare', '/a b,c.jpg', 640, 75)).toBe(
    '/cdn-cgi/image/width=640,quality=75,format=auto/a%20b%2Cc.jpg',
  )
  expect(loaderUrl('cloudflare', 'https://images.example.org/a%20b?one=1&two=2', 640, 75)).toBe(
    '/cdn-cgi/image/width=640,quality=75,format=auto/https://images.example.org/a%20b?one=1&two=2',
  )
  expect(loaderUrl('netlify', '/a b.jpg', 640, 75)).toBe(
    '/.netlify/images?url=%2Fa%20b.jpg&w=640&q=75',
  )
  expect(loaderUrl('https://cdn/{src}?w={w}&q={q}', 'a.jpg', 1, 2)).toBe(
    'https://cdn/a.jpg?w=1&q=2',
  )
})

test('without the build, the options are the defaults', () => {
  expect(imageOptions()).toBe(DEFAULT_IMAGE_OPTIONS)
  expect(DEFAULT_IMAGE_OPTIONS.widths).toEqual([640, 960, 1280, 1920, 2560])
})
