/**
 * `<Image>`: responsive images from build-time data. The markup is a pure function of the props,
 * the `images` options and one flag per document (has the automatic priority image been chosen),
 * so the Rust runtime (`fyrqo::image`) renders the same bytes; shared fixtures check it.
 */
import {
  IMAGE_AUTO_PRIORITY,
  IMAGE_DEFAULT_SIZES,
  IMAGE_DENSITIES,
  IMAGE_LOADER,
  IMAGE_PRIORITY_MIN_WIDTH,
  IMAGE_QUALITY_LOADER,
  IMAGE_SIZES_AUTO,
  IMAGE_WIDTHS,
} from '@fyrqo/config/defaults'
import type { ImageOptions, ImageSource } from '@fyrqo/spec'

export { Image } from './image.tsx'
export type { ImageOptions, ImageSource }

/** `'none'`, `'vercel'`, `'netlify'`, or a URL template with `{src}`, `{w}` and `{q}`. */
export type ImageLoader = 'none' | 'vercel' | 'netlify' | (string & {})

export interface ImageProps {
  /** An imported image, a path listed in `images.public`, or any URL (through `loader`). */
  src: ImageSource | string
  /** Required: describe the image, or `''` when it is decorative. */
  alt: string
  /** Display width in CSS px. Without `sizes`, the srcset uses densities (`1x`, `2x`). */
  width?: number
  /** Derived from the aspect ratio when only `width` is given. */
  height?: number
  /** Layout widths (`(min-width: 60rem) 50vw, 100vw`); enables width descriptors. */
  sizes?: string
  /** The LCP image: `fetchpriority="high"`, loaded eagerly. Turns the automatic choice off. */
  priority?: boolean
  loading?: 'lazy' | 'eager'
  /** `low` for images hidden at first (carousels, menus); `high` is the same as `priority`. */
  fetchpriority?: 'high' | 'low'
  class?: string
  style?: string
  id?: string
  /** Overrides `images.loader` for this image (string sources only). */
  loader?: ImageLoader
}

/** The automatic priority choice of one document: `auto` until an image takes it or turns it off. */
export interface PriorityState {
  auto: boolean
}

/** A `<source>` of a `<picture>`. */
export interface ImageSourceTag {
  type: string
  srcset: string
  sizes?: string
}

/** What `<Image>` renders: `<picture>` with `sources` when there are any, else the bare `<img>`. */
export interface ImageMarkup {
  sources: ImageSourceTag[]
  /** `<img>` attributes, in the order they are written. */
  img: Record<string, string | number>
}

/** The `images` options when the build has not provided them (tests, other bundlers). */
export const DEFAULT_IMAGE_OPTIONS: ImageOptions = {
  widths: IMAGE_WIDTHS,
  densities: IMAGE_DENSITIES,
  sizes: IMAGE_DEFAULT_SIZES,
  sizesAuto: IMAGE_SIZES_AUTO,
  autoPriority: IMAGE_AUTO_PRIORITY === 'first',
  priorityMinWidth: IMAGE_PRIORITY_MIN_WIDTH,
  loader: IMAGE_LOADER,
  quality: IMAGE_QUALITY_LOADER,
  public: {},
}

// The build defines this (server and client bundles alike), so islands render what the server did.
declare const __FYRQO_IMAGES__: ImageOptions
let built = DEFAULT_IMAGE_OPTIONS
try {
  built = __FYRQO_IMAGES__
} catch {}

/** The app's `images` options, as the build resolved them. */
export function imageOptions(): ImageOptions {
  return built
}

const ESC: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}
const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => ESC[c] as string)

/** The URL a runtime loader serves `src` at, `w` pixels wide. */
export function loaderUrl(loader: ImageLoader, src: string, w: number, q: number): string {
  if (loader === 'vercel') return `/_vercel/image?url=${encodeURIComponent(src)}&w=${w}&q=${q}`
  if (loader === 'netlify') return `/.netlify/images?url=${encodeURIComponent(src)}&w=${w}&q=${q}`
  return loader.replaceAll('{src}', src).replaceAll('{w}', String(w)).replaceAll('{q}', String(q))
}

/** `[width, url]` candidates per format (`''`: the one format a loader negotiates). */
type Candidates = [format: string, files: [number, string][]][]

function candidates(src: ImageSource | string, loader: ImageLoader, o: ImageOptions): Candidates {
  if (typeof src === 'string')
    return loader === 'none'
      ? []
      : [['', o.widths.map((w): [number, string] => [w, loaderUrl(loader, src, w, o.quality)])]]
  return Object.entries(src.files ?? {}).map(([format, files]) => [
    format,
    Object.entries(files)
      .map(([w, url]): [number, string] => [Number(w), url])
      .sort((a, b) => a[0] - b[0]),
  ])
}

/**
 * The markup of one `<Image>`. `state` is the document's automatic priority choice (server
 * rendering only); an image that takes it sets `state.auto` to false.
 */
export function imageMarkup(
  props: ImageProps,
  options: ImageOptions = imageOptions(),
  state?: PriorityState,
): ImageMarkup {
  const src = (typeof props.src === 'string' && options.public?.[props.src]) || props.src
  let width = props.width
  let height = props.height
  if (typeof src !== 'string' && src.width > 0 && src.height > 0) {
    if (width === undefined && height === undefined) {
      width = src.width
      height = src.height
    } else if (height === undefined)
      height = Math.round(((width as number) * src.height) / src.width)
    else if (width === undefined) width = Math.round((height * src.width) / src.height)
  }
  let high = props.priority === true || props.fetchpriority === 'high'
  if (high) {
    if (state) state.auto = false
  } else if (
    state?.auto &&
    options.autoPriority &&
    props.loading === undefined &&
    props.fetchpriority === undefined &&
    width !== undefined &&
    width >= options.priorityMinWidth
  ) {
    high = true
    state.auto = false
  }
  const lazy = !high && props.loading !== 'eager'
  const fallback = typeof src === 'string' ? '' : src.format
  const sets = candidates(src, props.loader ?? options.loader, options)
  // With `sizes`, or no display width: width descriptors. Else densities of the display width.
  const bySize = props.sizes !== undefined || props.width === undefined
  const sizes = bySize
    ? lazy && options.sizesAuto
      ? `auto, ${props.sizes ?? options.sizes}`
      : (props.sizes ?? options.sizes)
    : undefined
  const srcset = (files: [number, string][]): [string, string] => {
    if (bySize) {
      const last = files[files.length - 1] as [number, string]
      return [files.map(([w, url]) => `${url} ${w}w`).join(', '), last[1]]
    }
    const picked: string[] = []
    const parts: string[] = []
    for (const d of options.densities) {
      const want = (width as number) * d
      const file = files.find(([w]) => w >= want) ?? (files[files.length - 1] as [number, string])
      if (picked.includes(file[1])) continue
      picked.push(file[1])
      parts.push(`${file[1]} ${d}x`)
    }
    return [parts.join(', '), picked[0] as string]
  }
  const sources: ImageSourceTag[] = []
  const img: Record<string, string | number> = {
    src: typeof src === 'string' ? src : src.src,
  }
  for (const [format, files] of sets) {
    if (files.length === 0) continue
    const [set, first] = srcset(files)
    if (format === fallback || format === '') {
      img.src = first
      img.srcset = set
      if (sizes !== undefined) img.sizes = sizes
    } else
      sources.push({
        type: `image/${format}`,
        srcset: set,
        ...(sizes !== undefined ? { sizes } : {}),
      })
  }
  if (width !== undefined) img.width = width
  if (height !== undefined) img.height = height
  img.alt = props.alt ?? ''
  if (props.id !== undefined) img.id = props.id
  if (props.class !== undefined) img.class = props.class
  if (props.style !== undefined) img.style = props.style
  if (high) img.fetchpriority = 'high'
  else if (lazy) {
    img.loading = 'lazy'
    img.decoding = 'async'
  } else img.loading = 'eager'
  if (!high && props.fetchpriority === 'low') img.fetchpriority = 'low'
  return { sources, img }
}

/** The `<img>` tag of a markup. */
export function imgTag(img: ImageMarkup['img']): string {
  let out = '<img'
  for (const [name, value] of Object.entries(img)) out += ` ${name}="${escapeHtml(String(value))}"`
  return `${out}>`
}

/** The inside of the `<picture>`: its sources, then the `<img>`. */
export function pictureInner(m: ImageMarkup): string {
  let out = ''
  for (const s of m.sources) {
    out += `<source type="${escapeHtml(s.type)}" srcset="${escapeHtml(s.srcset)}"`
    if (s.sizes !== undefined) out += ` sizes="${escapeHtml(s.sizes)}"`
    out += '>'
  }
  return out + imgTag(m.img)
}

/** The whole `<Image>` as HTML. */
export function imageHtml(m: ImageMarkup): string {
  return m.sources.length > 0 ? `<picture>${pictureInner(m)}</picture>` : imgTag(m.img)
}

/** Renders `<Image>` to HTML: what both runtimes write. */
export function renderImage(
  props: ImageProps,
  options: ImageOptions = imageOptions(),
  state?: PriorityState,
): string {
  return imageHtml(imageMarkup(props, options, state))
}
