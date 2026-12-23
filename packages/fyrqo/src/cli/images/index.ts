/**
 * The image pipeline (RFC 0005). Importing an image (`import hero from './hero.jpg'`) reads its
 * header, records the files the build must write, and returns an `ImageSource` with their URLs.
 * Production builds encode them after bundling, in a worker pool, through a content-addressed
 * cache in `.fyrqo/cache/images`; `fyrqo dev` encodes each file when it is first requested.
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
} from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import type { BunPlugin } from 'bun'
import { IMAGE_MAX_PIXELS } from '#config/defaults-media'
import type { ImageOptions, ImageSource } from '#spec'
import { allowedAsset, type PublicAssets } from '../public-assets.ts'
import { type Codec, type DecodeFormat, type EncodeFormat, jsquash } from './codecs.ts'
import { atOnce, freeMemory } from './memory.ts'
import { EncoderPool, type EncodeTask } from './pool.ts'
import { probe } from './probe.ts'

/** `images` in `fyrqo.config.ts`. */
export interface ImagesConfig {
  /** Widths (px) imported images are encoded at, never above the source width. */
  widths?: number[]
  /** Densities offered for an image with a display `width` and no `sizes`. */
  densities?: number[]
  /** Modern formats offered before the source's own format. `[]`: the source format only. */
  formats?: ('avif' | 'webp')[]
  quality?: { avif?: number; webp?: number; jpeg?: number; loader?: number }
  /** AVIF encoder speed, 0 (slowest, smallest) … 10 (fastest). */
  avifSpeed?: number
  /** `sizes` when an image has neither `sizes` nor `width`. */
  sizes?: string
  /** Lazy images get `sizes="auto, …"`. */
  sizesAuto?: boolean
  /** `'first'`: the first large image of each document gets `fetchpriority="high"`. */
  priority?: 'first' | false
  /** Display width (CSS px) an image needs to be chosen automatically. */
  priorityMinWidth?: number
  /** How a string `src` gets a srcset: `'none'`, `'vercel'`, `'netlify'`, `'cloudflare'` or a URL template. */
  loader?: string
  /** URL patterns a runtime loader may fetch (Vercel `remotePatterns`, Netlify `remote_images`). */
  remote?: string[]
  /** Globs under `public/` encoded at build, for `<Image src="/photos/a.jpg">`. */
  public?: string[]
  /** Encoder workers. Default: half the CPU cores, and no more than the free memory holds. */
  jobs?: number
  /** Largest source accepted, in pixels (width × height): larger ones fail the build. Default 40 000 000. */
  maxPixels?: number
  cache?: { maxAgeDays?: number }
}

export interface ResolvedImages {
  widths: number[]
  densities: number[]
  formats: ('avif' | 'webp')[]
  quality: { avif: number; webp: number; jpeg: number; loader: number }
  avifSpeed: number
  sizes: string
  sizesAuto: boolean
  priority: 'first' | false
  priorityMinWidth: number
  loader: string
  remote: string[]
  public: string[]
  jobs: number
  /** Nobody chose the number of `jobs`: fewer run when the free memory holds no more. */
  jobsFit: boolean
  maxPixels: number
  maxAgeDays: number
  /** Absolute. */
  cacheDir: string
  /** Where encoded images are served, and their folder in the client output: `img/` in `assetsPrefix` (`/_fyrqo/img/`). */
  prefix: string
  /** The app's root, where the codecs are installed (RFC 0013). */
  root: string
}

/** Image files that become an `ImageSource` when imported. */
export const IMAGE_FILE = /\.(jpe?g|png|webp|avif|gif|svg)$/i

const EXT: Record<string, string> = {
  jpeg: 'jpg',
  png: 'png',
  webp: 'webp',
  avif: 'avif',
  gif: 'gif',
  svg: 'svg',
}
const MIME: Record<string, string> = {
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  avif: 'image/avif',
  gif: 'image/gif',
  svg: 'image/svg+xml',
}

/** One file the build writes under `images.prefix` (`/_fyrqo/img/`). */
type Output =
  | { kind: 'copy'; source: string }
  | {
      kind: 'encode'
      source: string
      decode: DecodeFormat
      orientation: number
      /** Width × height of the source. */
      pixels: number
      format: EncodeFormat
      width: number
      height: number
      /** Content-addressed cache file name. */
      key: string
    }

const sha = (data: string | Uint8Array): string =>
  new Bun.CryptoHasher('sha256').update(data).digest('hex')

/** The widths a source is encoded at: never upscaled; the source width when it is smaller than the largest. */
export function sourceWidths(width: number, widths: number[]): number[] {
  const out = widths.filter((w) => w <= width)
  if (width < Math.max(...widths) && !out.includes(width)) out.push(width)
  return [...new Set(out)].sort((a, b) => a - b)
}

/**
 * What an image file becomes: its `ImageSource` and the files to write (by URL file name). `codec` is asked for
 * only when the image is encoded (SVG and GIF are copied, and need no codec installed).
 */
export function describeImage(
  file: string,
  bytes: Uint8Array,
  images: Pick<ResolvedImages, 'widths' | 'formats' | 'quality' | 'avifSpeed' | 'root' | 'prefix'> &
    Partial<Pick<ResolvedImages, 'maxPixels'>>,
  codec: () => Pick<Codec, 'version'> = () => jsquash(images.root),
): { source: ImageSource; outputs: Map<string, Output> } {
  const p = probe(bytes, file)
  const maxPixels = images.maxPixels ?? IMAGE_MAX_PIXELS
  if (p.width * p.height > maxPixels)
    throw new Error(
      `[fyrqo] ${file}: ${p.width}×${p.height} is more than ${maxPixels.toLocaleString('en')} pixels (\`images.maxPixels\`). Resize it before adding it.`,
    )
  const name =
    basename(file, extname(file))
      .replace(/[^\w-]+/g, '-')
      .slice(0, 48) || 'image'
  const bytesHash = sha(bytes)
  const outputs = new Map<string, Output>()
  // SVG is served as it is; GIF too (jSquash has no GIF codec, and animation would be lost). The bytes are the file.
  if (p.format === 'svg' || p.format === 'gif') {
    const out = `${name}.${bytesHash.slice(0, 8)}.${EXT[p.format]}`
    outputs.set(out, { kind: 'copy', source: file })
    return {
      source: {
        src: `${images.prefix}${out}`,
        width: p.width,
        height: p.height,
        format: p.format,
        files: {},
      },
      outputs,
    }
  }
  const { version } = codec()
  const settings = [images.quality, images.avifSpeed, version]
  const hash = sha(bytesHash + JSON.stringify([settings, images.widths, images.formats])).slice(
    0,
    8,
  )
  const fallback: EncodeFormat = p.format
  const formats: EncodeFormat[] = [...images.formats.filter((f) => f !== fallback), fallback]
  const files: Record<string, Record<string, string>> = {}
  const widths = sourceWidths(p.width, images.widths)
  for (const format of formats) {
    const urls: Record<string, string> = {}
    for (const width of widths) {
      const height = Math.max(1, Math.round((width * p.height) / p.width))
      const out = `${name}.${hash}.${width}.${EXT[format]}`
      urls[width] = `${images.prefix}${out}`
      const quality =
        format === 'avif'
          ? [images.quality.avif, images.avifSpeed]
          : format === 'webp'
            ? images.quality.webp
            : format === 'jpeg'
              ? images.quality.jpeg
              : 0
      outputs.set(out, {
        kind: 'encode',
        source: file,
        decode: p.format,
        orientation: p.orientation,
        pixels: p.width * p.height,
        format,
        width,
        height,
        key: `${sha(JSON.stringify([bytesHash, format, width, quality, version])).slice(0, 32)}.${EXT[format]}`,
      })
    }
    files[format] = urls
  }
  const largest = widths[widths.length - 1] as number
  return {
    source: {
      src: files[fallback]?.[largest] as string,
      width: p.width,
      height: p.height,
      format: p.format,
      files,
    },
    outputs,
  }
}

/** The build's images: every source seen, and the files they need. Kept across dev rebuilds. */
export class ImagePipeline {
  /** Output file name → how to make it. */
  readonly outputs = new Map<string, Output>()
  private readonly sources = new Map<string, { mtime: number; source: ImageSource }>()
  private pool: EncoderPool | undefined
  private readonly pending = new Map<string, Promise<void>>()

  constructor(
    readonly images: ResolvedImages,
    private readonly publicDir: string,
    private readonly free: () => number = () => freeMemory(images.root),
  ) {}

  /** The `ImageSource` of a file (measured once per change). */
  source(file: string): ImageSource {
    const mtime = statSync(file).mtimeMs
    const known = this.sources.get(file)
    if (known && known.mtime === mtime) return known.source
    const { source, outputs } = describeImage(file, readFileSync(file), this.images)
    for (const [k, v] of outputs) this.outputs.set(k, v)
    this.sources.set(file, { mtime, source })
    return source
  }

  /** `images.public` files by URL path. */
  publicSources(allowed?: PublicAssets): Record<string, ImageSource> {
    const out: Record<string, ImageSource> = {}
    if (!existsSync(this.publicDir)) return out
    const files = new Set<string>()
    for (const pattern of this.images.public)
      for (const rel of new Bun.Glob(pattern).scanSync({ cwd: this.publicDir }))
        if (IMAGE_FILE.test(rel)) files.add(rel.split('\\').join('/'))
    for (const rel of [...files].sort()) {
      const file = join(this.publicDir, rel)
      if (!allowed || allowedAsset(this.publicDir, file, allowed))
        out[`/${rel}`] = this.source(file)
    }
    return out
  }

  /** What `<Image>` reads at render time (`AppOptions.images`, and the bundles' copy). */
  renderOptions(publicSources: Record<string, ImageSource>): ImageOptions {
    const i = this.images
    return {
      widths: i.widths,
      densities: i.densities,
      sizes: i.sizes,
      sizesAuto: i.sizesAuto,
      autoPriority: i.priority === 'first',
      priorityMinWidth: i.priorityMinWidth,
      loader: i.loader,
      quality: i.quality.loader,
      public: publicSources,
    }
  }

  /** Bun plugin: `import x from './x.jpg'` gives its `ImageSource` (CSS `url()`s are left alone). */
  plugin(): BunPlugin {
    return {
      name: 'fyrqo:images',
      setup: (build) => {
        build.onResolve({ filter: IMAGE_FILE }, (args) => {
          if (args.kind !== 'import-statement' && args.kind !== 'dynamic-import') return undefined
          return {
            path: Bun.resolveSync(args.path, dirname(args.importer)),
            namespace: 'fyrqo-image',
          }
        })
        build.onLoad({ filter: /.*/, namespace: 'fyrqo-image' }, (args) => ({
          contents: `export default ${JSON.stringify(this.source(args.path))}\n`,
          loader: 'js',
        }))
      },
    }
  }

  private cacheFile(key: string): string {
    return join(this.images.cacheDir, key)
  }

  /** How many of these pictures are encoded at once, and what the log says about it. */
  private atOnce(names: string[]): { jobs: number; note: string } {
    const { jobs, jobsFit } = this.images
    const pixels = new Map<string, number>()
    for (const name of names) {
      const o = this.outputs.get(name)
      if (o?.kind === 'encode') pixels.set(o.source, o.pixels)
    }
    return jobsFit && pixels.size > 0
      ? atOnce([...pixels.values()], jobs, this.free())
      : { jobs, note: '' }
  }

  /** Encodes the missing cache files of these outputs (grouped per source: one decode each). */
  private async encode(names: string[], jobs = this.atOnce(names).jobs): Promise<void> {
    const tasks = new Map<string, EncodeTask>()
    const waits: Promise<void>[] = []
    for (const name of names) {
      const o = this.outputs.get(name)
      if (o?.kind !== 'encode') continue
      const file = this.cacheFile(o.key)
      const running = this.pending.get(file)
      if (running) waits.push(running)
      if (running || existsSync(file)) continue
      let task = tasks.get(o.source)
      if (!task) {
        task = {
          root: this.images.root,
          file: o.source,
          decode: o.decode,
          orientation: o.orientation,
          settings: { quality: this.images.quality, avifSpeed: this.images.avifSpeed },
          outputs: [],
        }
        tasks.set(o.source, task)
      }
      if (!task.outputs.some((t) => t.file === file))
        task.outputs.push({ format: o.format, width: o.width, height: o.height, file })
    }
    if (tasks.size > 0) {
      this.pool ??= new EncoderPool(jobs)
      const pool = this.pool
      pool.limit(jobs)
      for (const task of tasks.values()) {
        const run = pool.run(task)
        for (const out of task.outputs) this.pending.set(out.file, run)
        waits.push(
          run.finally(() => {
            for (const out of task.outputs) this.pending.delete(out.file)
          }),
        )
      }
    }
    await Promise.all(waits)
  }

  /** Production: encodes what is missing and writes every file into `clientDir`. */
  async write(clientDir: string, log: (m: string) => void = () => {}): Promise<number> {
    const names = [...this.outputs.keys()]
    if (names.length === 0) return 0
    const missing = names.filter((n) => {
      const o = this.outputs.get(n)
      return o?.kind === 'encode' && !existsSync(this.cacheFile(o.key))
    })
    const { jobs, note } = this.atOnce(missing)
    if (missing.length > 0)
      log(`images: encoding ${missing.length} file${missing.length === 1 ? '' : 's'}${note}`)
    await this.encode(missing, jobs)
    const dir = join(clientDir, this.images.prefix.slice(1))
    mkdirSync(dir, { recursive: true })
    const now = new Date()
    for (const [name, o] of this.outputs) {
      if (o.kind === 'copy') copyFileSync(o.source, join(dir, name))
      else {
        const cached = this.cacheFile(o.key)
        copyFileSync(cached, join(dir, name))
        // Last use, for pruning.
        utimesSync(cached, now, now)
      }
    }
    return names.length
  }

  /** Deletes cache files no build has used for `images.cache.maxAgeDays`. */
  prune(): void {
    const dir = this.images.cacheDir
    if (!existsSync(dir)) return
    const before = Date.now() - this.images.maxAgeDays * 86_400_000
    for (const f of readdirSync(dir)) {
      const file = join(dir, f)
      if (statSync(file).mtimeMs < before) rmSync(file, { force: true })
    }
  }

  /** Dev: answers `/_fyrqo/img/<file>` (`images.prefix`), encoding it on first request. */
  async serve(pathname: string): Promise<Response | null> {
    const name = this.name(pathname)
    const o = this.outputs.get(name)
    if (!o) return null
    let file = o.source
    if (o.kind === 'encode') {
      await this.encode([name])
      file = this.cacheFile(o.key)
    }
    return new Response(Bun.file(file), {
      headers: {
        'content-type': MIME[extname(name).slice(1)] ?? 'application/octet-stream',
        'cache-control': 'no-cache',
      },
    })
  }

  /** Whether a page of this app has the image at this path. */
  has(pathname: string): boolean {
    return this.outputs.has(this.name(pathname))
  }

  private name(pathname: string): string {
    const { prefix } = this.images
    return pathname.startsWith(prefix) ? pathname.slice(prefix.length) : ''
  }

  /** Stops the encoder workers. */
  close(): void {
    this.pool?.close()
    this.pool = undefined
  }
}
