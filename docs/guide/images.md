---
title: Images
description: Responsive images from the build — AVIF and WebP at several widths, srcset and sizes, no layout shift, and fetch priority for the LCP image.
section: Data & server
order: 15
---

# Images

## Install

The build encodes images with the Squoosh codecs (WebAssembly). They are your app's dev dependencies, not
Fyrqo's: install them once (or run `fyrqo add images`, which runs the same command):

```bash
bun add -d @jsquash/avif @jsquash/jpeg @jsquash/oxipng @jsquash/png @jsquash/resize @jsquash/webp
```

Without them, a build that imports a JPEG, PNG, WebP or AVIF stops with this command. SVG and GIF files are copied
as they are and need no codec.

## Usage

Import an image and render it with `<Image>`:

```tsx title="src/routes/+page.tsx"
import { Image } from 'fyrqo/image'
import hero from '../images/hero.jpg'

export default function Home() {
  return <Image src={hero} alt="A fjord at dawn" sizes="(min-width: 60rem) 50vw, 100vw" />
}
```

The build measures the file, encodes it as AVIF, WebP and its own format at several widths, and
the page gets:

```html
<picture>
  <source type="image/avif" srcset="/_fyrqo/img/hero.3f9a12c0.640.avif 640w, … 2560w" sizes="(min-width: 60rem) 50vw, 100vw">
  <source type="image/webp" srcset="/_fyrqo/img/hero.3f9a12c0.640.webp 640w, …" sizes="(min-width: 60rem) 50vw, 100vw">
  <img src="/_fyrqo/img/hero.3f9a12c0.2560.jpg" srcset="…" sizes="(min-width: 60rem) 50vw, 100vw"
       width="3000" height="2000" alt="A fjord at dawn" fetchpriority="high">
</picture>
```

- The browser picks the format it supports and the smallest file that fills the layout width at
  its pixel density.
- `width` and `height` give the aspect ratio before the file arrives, so nothing shifts (CLS).
- Images are lazy (`loading="lazy" decoding="async"`), except the page's main image, which loads
  first (`fetchpriority="high"`, see [Priority](#priority)).
- No JavaScript: it is all HTML attributes. The files have hashed names under `/_fyrqo/img/`, so
  every host serves them as immutable ([Caching](/docs/caching)).

The same `<Image>` renders the same bytes on the [Rust runtime](/docs/rust-backend) and in a server in [Duoryn](/docs/duoryn).

In an island, `<Image>` follows its props as a native `<img>` does: when `src`, `alt` or the size change (another record), the same element is updated, and it becomes a `<picture>` (or back) when the source changes between a plain and a responsive image.

## Props

| Prop | Type | What it does |
| --- | --- | --- |
| `src` | imported image, or a string | An import, a path listed in `images.public`, or any URL (see [String sources](#string-sources)) |
| `alt` | `string` | Required. `''` for a decorative image |
| `sizes` | `string` | The width the image takes in the layout, per media condition. Enables width descriptors |
| `width`, `height` | `number` | The display size in CSS pixels. Give one and the other follows the aspect ratio |
| `priority` | `boolean` | This is the page's main (LCP) image: `fetchpriority="high"`, loaded eagerly |
| `loading` | `'lazy' \| 'eager'` | Default `lazy` |
| `fetchpriority` | `'high' \| 'low'` | `low` for images hidden at first (carousels, menus); `high` is `priority` |
| `class`, `style`, `id` | | Passed to the `<img>` |
| `loader` | `string` | A [runtime loader](#string-sources) for this image only |

## Widths, `sizes` and densities

**With `sizes`** (or with neither `sizes` nor `width`), the srcset lists every encoded width:
`images.widths` up to the source's own width, plus the source width when it is smaller than the
largest (images are never upscaled). `sizes` tells the browser how wide the image is laid out;
without it, `images.sizes` (`100vw`) is used. Lazy images get `sizes="auto, …"`: browsers that
support it use the laid-out width, the others the rest of the list.

**With `width` and no `sizes`** — a fixed-size image, like an avatar — the srcset uses pixel
densities (`images.densities`, `1x` and `2x`): for each, the smallest encoded file at least
`width × density` wide.

```tsx
<Image src={avatar} alt="Ada" width={64} />            {/* 1x, 2x */}
<Image src={photo} alt="" sizes="(min-width: 40rem) 20rem, 50vw" />
```

## Priority

The largest image near the top of a page is usually its Largest Contentful Paint. It should not be
lazy, and it should load before other images. So in each server-rendered page, the **first**
`<Image>` at least `images.priorityMinWidth` (200) CSS pixels wide gets `fetchpriority="high"`
and loads eagerly — a small header logo before it doesn't count.

- `priority` on an image makes it the priority image, and turns the automatic choice off for the
  images after it.
- An image with `loading` or `fetchpriority` set is never chosen automatically.
- Images in an island or in a `<Suspense>` region are never chosen: the region may stream in after
  the page, and islands render again in the browser.
- `images.priority: false` turns the automatic choice off; then only `priority` does it.

## Formats

`images.formats` (`['avif', 'webp']`) are offered before the source's own format, which is always
the fallback: a JPEG stays JPEG, a PNG stays PNG (transparency). `formats: []` gives a plain
`<img srcset>` in the source format.

SVG and GIF files are served as they are, with `width` and `height` and the loading attributes:
SVG is already resolution-independent, and animated GIFs would lose their animation.

Encoding uses the Squoosh codecs (MozJPEG, libwebp, libavif, oxipng) as WebAssembly, at build time
only: nothing reaches the browser or the server bundle. EXIF orientation is applied, and metadata
(EXIF, GPS, XMP) is not copied into the output.

## Images under `public/`

Files under `public/` are served as they are. To get responsive versions of some of them, list
them in `images.public`; `<Image>` then finds them by path:

```ts title="fyrqo.config.ts"
export default defineConfig({ images: { public: ['photos/**'] } })
```

```tsx
<Image src="/photos/harbour.jpg" alt="The harbour" width={320} />
```

## String sources

A URL known only at runtime (a CMS, user uploads) can't be encoded at build time. By default it
renders as a plain `<img>` with the loading attributes (give it `width` and `height`). With a
runtime loader, it gets a srcset from an image CDN, which also picks the format:

| `images.loader` | URLs | Setup |
| --- | --- | --- |
| `'none'` (default) | the `src` as is | — |
| `'vercel'` | `/_vercel/image?url=…&w=…&q=…` | `fyrqo/adapters/vercel` writes the `images` config (`sizes` from `images.widths`, `remotePatterns` from `images.remote`) |
| `'cloudflare'` | `/cdn-cgi/image/width=…,quality=…,format=auto/…` | Enable [image transformations](https://developers.cloudflare.com/images/transform-images/transform-via-url/) on your zone. Use a root-relative source or an HTTPS URL from an allowed origin. Configure allowed origins at Cloudflare. |
| `'netlify'` | `/.netlify/images?url=…&w=…&q=…` | `fyrqo/adapters/netlify` prints the `remote_images` for `netlify.toml` from `images.remote` |
| a template | e.g. `'https://img.example.com/{src}?width={w}&quality={q}'` | your CDN; `{src}` is the `src` as given |

The widths a loader asks for are `images.widths`, and the quality `images.quality.loader`.

Vercel and Netlify convert pictures from other sites only when you name them, so that nobody else uses your account:
`images: { remote: ['https://cms.example.com/uploads/**'] }`. In the path, `*` stands for a part of one folder or file
name and `**` for any number of them. In the host, `*.example.com` stands for every subdomain. A port other than the
usual one has to be in the pattern (`https://cms.example.com:8443/**`). The adapter writes these as the regular
expressions that its host reads, also when only a single image has a `loader`.

## Dev and the cache

`fyrqo dev` renders the same markup as the build, but encodes each file the first time the browser
asks for it. Encoded files are cached in `.fyrqo/cache/images` by content (source bytes, format,
width, quality, codec version), so rebuilds only encode what changed, and files no build has used
for `images.cache.maxAgeDays` (30) are deleted. In CI, keep `.fyrqo/cache/images` between runs.

`images.jobs` encoder workers run in parallel, each with one picture. The default is half the CPU cores, and no more
pictures at once than the free memory holds: one of 2 megapixels takes about 0.4 GB, and a photo of 24 megapixels
(6000 × 4000) 1.6 GB. Smaller pictures go on beside a large one. The build says so when the memory is what holds it
back. A number of your own is used as it is, whatever is free. An original twice as wide as your largest
`images.widths` is enough: a larger one only takes more time and memory.

A source over `images.maxPixels` (40 000 000: width × height) fails the build, which guards against decompression
bombs and running out of memory. Raise it for larger originals.

## Config

All options are under `images` in `fyrqo.config.ts`; see [the options table](/docs/config). For
example:

```ts title="fyrqo.config.ts"
export default defineConfig({
  images: {
    widths: [480, 960, 1600],
    formats: ['avif'],
    quality: { avif: 45 },
  },
})
```

## Types

`fyrqo sync` (and `dev`, `build`) declares image modules in `.fyrqo/types/assets.d.ts`: an image
import is an `ImageSource` (`import type { ImageSource } from 'fyrqo/image'`):

```ts
interface ImageSource {
  src: string // the fallback file at the largest width
  width: number // intrinsic size, after EXIF orientation
  height: number
  format: 'jpeg' | 'png' | 'webp' | 'avif' | 'gif' | 'svg'
  files?: Record<string, Record<string, string>> // format → width → URL
}
```

Colours are not converted: a Display P3 photo keeps its pixel values but loses its ICC profile.
Export images as sRGB.
