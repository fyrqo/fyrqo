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
} from '#config/defaults-media'
import { escapeHtml } from '#config/text'
import type { ImageOptions, ImageSource } from '#spec'
import {
  drawn,
  type ImageLook,
  type ImageSourceTag,
  isUrgent,
  knownSource,
  loaderUrl as loadedFrom,
  mayLead,
  sizeOf,
} from './markup.ts'

export { Image } from './image.tsx'
export type { ImageSourceTag } from './markup.ts'
export type { ImageOptions, ImageSource }

/** `'none'`, `'vercel'`, `'netlify'`, `'cloudflare'`, or a URL template with `{src}`, `{w}` and `{q}`. */
export type ImageLoader = 'none' | 'vercel' | 'netlify' | 'cloudflare' | (string & {})

/** The URL a runtime loader serves `src` at, `w` pixels wide. */
export const loaderUrl: (loader: ImageLoader, src: string, w: number, q: number) => string =
  loadedFrom

export interface ImageProps extends ImageLook {
  /** An imported image, a path listed in `images.public`, or any URL (through `loader`). */
  src: ImageSource | string
  /** Overrides `images.loader` for this image (string sources only). */
  loader?: ImageLoader
}

/** The automatic priority choice of one document: `auto` until an image takes it or turns it off. */
export interface PriorityState {
  auto: boolean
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

declare const __FYRQO_BROWSER__: true | undefined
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

/**
 * The markup of one `<Image>`. `state` is the document's automatic priority choice (server
 * rendering only); an image that takes it sets `state.auto` to false.
 */
export function imageMarkup(
  props: ImageProps,
  options: ImageOptions = imageOptions(),
  state?: PriorityState,
): ImageMarkup {
  const path = typeof props.src === 'string' ? props.src : ''
  const source = knownSource(path, typeof props.src === 'string' ? undefined : props.src, options)
  let high = isUrgent(props)
  // Only a server chooses which image leads: a browser's bundle has none of this.
  if (typeof __FYRQO_BROWSER__ === 'undefined' && state) {
    high ||= state.auto && mayLead(props, sizeOf(props, source).width, options)
    if (high) state.auto = false
  }
  const { sources, ...shown } = drawn(path, source, props, options, high)
  const eager = props.loading === 'eager'
  const img: Record<string, string | number> = {}
  for (const [name, value] of Object.entries({
    ...shown,
    alt: props.alt ?? '',
    id: props.id,
    class: props.class,
    style: props.style,
    loading: high ? undefined : eager ? 'eager' : 'lazy',
    decoding: high || eager ? undefined : 'async',
    fetchpriority: high ? 'high' : props.fetchpriority === 'low' ? 'low' : undefined,
  }))
    if (value !== undefined) img[name] = value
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
