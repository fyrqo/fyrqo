/**
 * What an `<Image>` is, worked out from its props and the `images` options. These functions are compiled to Duoryn too
 * (`server.tsx`), so they take plain records and lists.
 */
import type { ImageOptions, ImageSource } from '#spec'

/** What an `<Image>` may say, but for its `src`. */
export interface ImageLook {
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
  loader?: string
}

/** A `<source>` of a `<picture>`. */
export interface ImageSourceTag {
  type: string
  srcset: string
  sizes?: string | undefined
}

/** One of the files of an image. */
interface Candidate {
  width: number
  url: string
}

/** The files in one format. `format`: `''` for the one that a loader negotiates. */
interface Candidates {
  format: string
  files: Candidate[]
}

/** The URL a runtime loader serves `src` at, `w` pixels wide. */
export function loaderUrl(loader: string, src: string, w: number, q: number): string {
  if (loader === 'vercel' || loader === 'netlify') {
    const path = loader === 'vercel' ? '_vercel/image' : '.netlify/images'
    return `/${path}?url=${encodeURIComponent(src)}&w=${w}&q=${q}`
  }
  if (loader === 'cloudflare') {
    // The source is a path, not a query parameter. Preserve remote URLs and existing escapes.
    // All up to a space, and a comma, would end the URL in a srcset.
    const source = src.replace(/^\/+/, '').replace(/[^!-+\--\uffff]/g, (c) => encodeURIComponent(c))
    return `/cdn-cgi/image/width=${w},quality=${q},format=auto/${source}`
  }
  return loader.replaceAll('{src}', src).replaceAll('{w}', `${w}`).replaceAll('{q}', `${q}`)
}

function candidates(
  path: string,
  source: ImageSource | undefined,
  loader: string,
  o: ImageOptions,
): Candidates[] {
  if (source)
    return Object.entries(source.files ?? {}).map(([format, files]) => ({
      format,
      files: Object.entries(files)
        .map(([w, url]) => ({ width: Number(w), url }))
        .sort((a, b) => a.width - b.width),
    }))
  const widths = loader === 'none' ? [] : o.widths
  const files = widths.map((width) => ({ width, url: loaderUrl(loader, path, width, o.quality) }))
  return [{ format: '', files }]
}

/** The image as the build knows it, where `path` is one of `images.public`. */
export const knownSource = (
  path: string,
  source: ImageSource | undefined,
  o: ImageOptions,
): ImageSource | undefined => source ?? o.public?.[path]

/** The display size of an image, as far as it is known. */
interface Size {
  width: number | undefined
  height: number | undefined
}

/** The display size: as it is given, and from the image's own size. */
export function sizeOf(look: ImageLook, source: ImageSource | undefined): Size {
  let { width, height } = look
  if (source && source.width > 0 && source.height > 0) {
    width ??=
      height === undefined ? source.width : Math.round((height * source.width) / source.height)
    height ??= Math.round((width * source.height) / source.width)
  }
  return { width, height }
}

/** Whether the image has asked for the priority. */
export const isUrgent = (look: ImageLook): boolean =>
  look.priority === true || look.fetchpriority === 'high'

/** Whether the image takes the automatic priority when it is the first that could. */
export const mayLead = (look: ImageLook, width: number | undefined, o: ImageOptions): boolean =>
  o.autoPriority &&
  look.loading === undefined &&
  look.fetchpriority === undefined &&
  width !== undefined &&
  width >= o.priorityMinWidth

/** The `srcset` of some files, and the first URL in it that a browser without `srcset` gets. */
interface Set {
  srcset: string
  src: string
}

/** With `width`, the densities of the display width. Else width descriptors. */
function setOf(
  files: Candidate[],
  width: number | undefined,
  densities: number[],
): Set | undefined {
  const last = files[files.length - 1]
  if (!last) return undefined
  if (width === undefined)
    return { srcset: files.map((file) => `${file.url} ${file.width}w`).join(', '), src: last.url }
  const picked: string[] = []
  const parts: string[] = []
  for (const d of densities) {
    const { url } = files.find((file) => file.width >= width * d) ?? last
    if (picked.includes(url)) continue
    picked.push(url)
    parts.push(`${url} ${d}x`)
  }
  return { srcset: parts.join(', '), src: picked[0] ?? last.url }
}

/** What an `<Image>` shows: the sources of its `<picture>`, and what its `<img>` has of them. */
export interface Drawn {
  sources: ImageSourceTag[]
  src: string
  srcset: string | undefined
  sizes: string | undefined
  width: number | undefined
  height: number | undefined
}

/** The image `source`, or the one at `path`. `high`: it has the priority. */
export function drawn(
  path: string,
  source: ImageSource | undefined,
  look: ImageLook,
  o: ImageOptions,
  high: boolean,
): Drawn {
  const { width, height } = sizeOf(look, source)
  const auto = !high && look.loading !== 'eager' && o.sizesAuto ? 'auto, ' : ''
  // With `sizes`, or no display width: width descriptors. Else densities of the display width.
  const bySize = look.sizes !== undefined || look.width === undefined
  const sizes = bySize ? auto + (look.sizes ?? o.sizes) : undefined
  const sources: ImageSourceTag[] = []
  let src = source ? source.src : path
  let srcset: string | undefined
  for (const { format, files } of candidates(path, source, look.loader ?? o.loader, o)) {
    const set = setOf(files, bySize ? undefined : width, o.densities)
    if (!set) continue
    if (format === '' || format === source?.format) {
      src = set.src
      srcset = set.srcset
    } else sources.push({ type: `image/${format}`, srcset: set.srcset, sizes })
  }
  return { sources, src, srcset, sizes: srcset === undefined ? undefined : sizes, width, height }
}
