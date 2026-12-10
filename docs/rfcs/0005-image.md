# RFC 0005: `@fyrqo/image`, responsive images from the build

- Start date: 2026-12-09
- Author(s): axxra
- Status: accepted
- Tracking issue: —

## Summary

A new package, `@fyrqo/image` (exported as `fyrqo/image`), with one component:

```tsx
import { Image } from 'fyrqo/image'
import hero from './hero.jpg'

<Image src={hero} alt="A fjord at dawn" sizes="(min-width: 60rem) 50vw, 100vw" />
```

- An imported image is measured and queued at build time; the build writes AVIF, WebP and the original format at the
  widths in the config (defaults in `defaults.ts`) under `/_fyrqo/img/`, with hashed, immutable names.
- The markup is a `<picture>` with `srcset`, `sizes`, `width`, `height` (no layout shift), `loading="lazy"` and
  `decoding="async"`, except for the first large image of a document, which gets `fetchpriority="high"` and loads
  eagerly.
- Encoding uses WebAssembly codecs that are a build dependency of the CLI only. Nothing new reaches the browser or the
  server bundle; the component is a pure function of build-time data.
- Results are cached in `.fyrqo/cache/images`, so rebuilds and dev stay fast.
- Images whose URL is only known at runtime (CMS, user uploads) can use a runtime loader: the Cloudflare Images
  binding (RFC 0003), Vercel's or Netlify's image CDN, or a URL template.
- The Rust runtime renders the same markup, byte for byte, checked by fixtures and the parity test.

## Motivation

- Images are usually the largest bytes on a page and the usual LCP element. Getting them right by hand means
  resizing to several widths, encoding two modern formats, writing `srcset`/`sizes`, keeping `width`/`height` in sync
  with the file, and remembering that the hero must not be lazy. Every app gets one of these wrong.
- Fyrqo has no answer today. `.fyrqo/types/assets.d.ts` declares only CSS (`packages/cli/src/app-types.ts:8-10`), so
  `import hero from './hero.jpg'` does not type-check; the Rust compiler skips image imports entirely
  (`packages/compiler/src/rust/module.ts:385`), so such a binding is unusable in portable code; CSS images are only
  inlined below 2 KB (`CSS_ASSET_INLINE_LIMIT`, `packages/config/src/defaults.ts:82`).
- The pieces exist: the CLI already decodes and resizes PNGs in plain TypeScript (`packages/cli/src/image.ts:1-5`),
  draws SVG with `@resvg/resvg-wasm` as a CLI-only dependency (`packages/cli/src/icons.ts:82-94`), and caches
  generated sets by content hash (`icons.ts:181-207`, RFC 0002). Hashed files under `ASSETS_PREFIX` are already served
  immutable by every host (`CACHE_IMMUTABLE`, `defaults.ts:92-93`; RFC 0001).

## Detailed design

### Current best practice this follows

- **Responsive images.** `srcset` with width descriptors plus `sizes` lets the browser pick by layout width and pixel
  density; density descriptors (`1x, 2x`) are for fixed-size images; `<picture>` with typed `<source>`s offers formats
  to browsers that support them, with the `<img>` as fallback
  ([MDN: responsive images](https://developer.mozilla.org/en-US/docs/Web/HTML/Guides/Responsive_images)).
- **`width`/`height`** on every `<img>` give the aspect ratio before the file arrives, avoiding layout shift (CLS).
- **Fetch priority.** Put `fetchpriority="high"` on the LCP image; never `loading="lazy"` on it; use `high` on at most
  one or two images; omit the attribute (not `auto`) for default priority; lazy-load below-the-fold images without
  `fetchpriority="low"` ([web.dev: Fetch Priority](https://web.dev/articles/fetch-priority); Chrome's Modern Web
  Guidance "optimize image priority"). Supported in Chrome/Edge 102+, Firefox 132+, Safari 17.2+; unsupported browsers
  ignore it.
- **`sizes="auto"`** for lazy images uses the laid-out width, so a wrong `sizes` cannot over-download. Chrome/Edge
  126+, Firefox 150+, not Safari yet; browsers that don't know `auto` skip it and use the rest of the list, so
  `sizes="auto, (min-width: 60rem) 50vw, 100vw"` is safe ([caniuse](https://caniuse.com/mdn-html_elements_img_sizes_auto),
  [web-features](https://web-platform-dx.github.io/web-features-explorer/features/sizes-auto/)).

### API (`@fyrqo/image`)

```ts
/** What importing an image gives you (generated at build time). */
export interface ImageSource {
  src: string                 // the fallback file at the largest width
  width: number; height: number // intrinsic size of the source, after EXIF orientation
  format: 'jpeg' | 'png' | 'webp' | 'avif' | 'gif' | 'svg'
  /** Encoded files: format → width → URL. Empty for SVG (served as is). */
  files: Partial<Record<'avif' | 'webp' | 'jpeg' | 'png', Record<number, string>>>
}

export interface ImageProps {
  src: ImageSource | string
  alt: string                 // required; '' for decorative images
  /** Display width in CSS px. Without `sizes`, the srcset uses densities (1x, 2x). */
  width?: number
  height?: number             // derived from the aspect ratio when only `width` is given
  /** Layout widths; enables width descriptors. Default when neither `sizes` nor `width`: `100vw`. */
  sizes?: string
  /** The LCP image: `fetchpriority="high"`, eager, no `decoding`. Turns off the automatic choice for this document. */
  priority?: boolean
  loading?: 'lazy' | 'eager'
  /** For images that are hidden at first (carousels, menus): `fetchpriority="low"`. */
  fetchpriority?: 'high' | 'low'
  class?: string; style?: string; id?: string
  /** Overrides `images.loader` for this image (string sources only). */
  loader?: ImageLoader
}

export function Image(props: ImageProps): JSX.Element
```

`ImageSource` comes from an import (`import hero from './hero.jpg'`, any file under `src/`) or from a file listed in
`images.public` (globs under `public/`, looked up by path: `<Image src="/photos/a.jpg" />`). Other strings (remote
URLs, CMS paths) go through a runtime loader, or render as a plain `<img>` with the given `width`/`height` and the
loading attributes, with a dev warning.

`.fyrqo/types/assets.d.ts` gains `declare module '*.jpg' { const image: import('@fyrqo/image').ImageSource; export
default image }` for jpg, jpeg, png, webp, avif, gif and svg.

### Markup

For `<Image src={hero} alt="A fjord" sizes="(min-width: 60rem) 50vw, 100vw" />` with a 3000×2000 JPEG, below the
first image of the page:

```html
<picture><source type="image/avif" srcset="/_fyrqo/img/hero.3f9a12c0.640.avif 640w, /_fyrqo/img/hero.3f9a12c0.960.avif 960w, /_fyrqo/img/hero.3f9a12c0.1280.avif 1280w, /_fyrqo/img/hero.3f9a12c0.1920.avif 1920w, /_fyrqo/img/hero.3f9a12c0.2560.avif 2560w" sizes="auto, (min-width: 60rem) 50vw, 100vw"><source type="image/webp" srcset="… same widths, .webp" sizes="auto, (min-width: 60rem) 50vw, 100vw"><img src="/_fyrqo/img/hero.3f9a12c0.2560.jpg" srcset="… same widths, .jpg" sizes="auto, (min-width: 60rem) 50vw, 100vw" width="3000" height="2000" alt="A fjord" loading="lazy" decoding="async"></picture>
```

Rules (one implementation per runtime, both driven by the same fixtures):

- **Widths.** With `sizes`: every `images.widths` entry below the source width, plus the source width when it is
  smaller than the largest entry (never upscaled). With `width` and no `sizes`: `width × d` for each
  `images.densities` entry, capped at the source width, as `1x`/`2x` descriptors. SVG: no srcset, no `<picture>`.
- **Formats.** One `<source>` per `images.formats` entry in order (default AVIF, then WebP), then the `<img>` in
  the source's own format (PNG stays PNG for transparency; GIF stays GIF, first frame only is not attempted:
  animated sources pass through unresized). If `formats` is empty, a bare `<img>` with no `<picture>`.
- **`width`/`height` attributes**: the display size when given, else the intrinsic size; the missing one from the
  aspect ratio, rounded.
- **Priority.** In each server-rendered document, the **first** `<Image>` rendered whose display width is at least
  `images.priorityMinWidth` (so the header logo doesn't win), and that has no `priority`, `loading` or
  `fetchpriority` prop, gets `fetchpriority="high"`, no `loading`, no `decoding`, and no `sizes="auto"` (which only
  works with lazy). `priority` anywhere in the document turns the automatic choice off. Implemented as a flag in the
  SSR render state (`packages/server/src/runtime.ts:218-224`) and the Rust render context; render order is document
  order in both runtimes, including streamed Suspense regions (rendered after the shell, so never "first"). Islands
  rendering on the client never get `high` automatically.
- **Lazy images**: `loading="lazy" decoding="async"` and `sizes="auto, …"` when `images.sizesAuto`.
- **Attribute order and escaping are fixed** (above), so the two runtimes can compare bytes.

### Build pipeline

1. **Import.** A Bun plugin (`packages/cli/src/images.ts`), registered in the server and client builds next to
   `fyrqoPlugin`, loads image files: it reads the header for dimensions and EXIF orientation (no full decode),
   hashes the bytes with the settings, records a job, and returns
   `export default { src, width, height, format, files }`. That is fast enough for dev rebuilds, which today take
   tens of milliseconds (`docs/ARCHITECTURE.md`, "Dev server").
2. **Encode** (production builds), after bundling: every job's missing outputs are encoded in a worker pool
   (`images.jobs`, default half the CPU cores like `rust.jobs`, `packages/cli/src/config.ts:401`; each worker holds the
   codecs, so the pool size is also the memory knob). Pipeline per source: decode → apply EXIF orientation → resize
   (Lanczos3, in linear light) → encode each format → write to `.fyrqo/cache/images/<key>.<ext>` → copy to
   `dist/client/_fyrqo/img/`. `<key>` is a hash of the source bytes, width, format, quality, AVIF speed and the codec
   package versions, so a codec upgrade re-encodes. Metadata (EXIF, GPS, XMP) is not copied: encoders get pixels only.
3. **Manifest.** `dist/server/images.json` (`ImageManifest`, a new spec type in `packages/spec/defs/index.ts`,
   generated to TS, JSON Schema and serde like the other build files in `docs/ARCHITECTURE.md`, "Two runtimes, one
   contract") lists `images.public` files by path, for string sources. Both runtimes load it at start.
4. **Dev.** The same plugin and markup, but no encode step: the dev server answers a request under
   `/_fyrqo/img/` that is not in the cache by encoding that one file on demand (then caching it). Markup is identical
   to production, so dev and build cannot drift; the first view of a new image is slow, later ones are instant.
5. **Cache hygiene.** Entries record their last use (mtime). `fyrqo build` deletes entries unused for
   `images.cache.maxAgeDays`. `.fyrqo/` is already git-ignored by the starter (`packages/create-fyrqo/template/_gitignore`).

Limits: sources over `IMAGE_MAX_PIXELS` fail with a clear error (decompression bombs, and memory on small machines);
wide-gamut (Display P3) sources are converted to sRGB only if the decoder exposes the ICC profile (open question 4).

### Codecs: jSquash

The codecs are dependencies of the `fyrqo` CLI package only (as `@resvg/resvg-wasm` already is), loaded with a
dynamic `import()` the first time an image is encoded, inside the worker pool. `@fyrqo/image` itself has **no
dependencies**: the component, srcset logic and loader URL builders are plain TS.

| Option | Licence | Install size | Last release | Runs in Bun without native code | Notes |
| --- | --- | --- | --- | --- | --- |
| **jSquash** `@jsquash/avif` 2.1.1, `webp` 1.5.0, `jpeg` 1.6.0 (MozJPEG), `png` 3.1.1, `resize` 2.1.1, `oxipng` 2.3.0 | Apache-2.0 wrappers; libavif/aom BSD-2, libwebp BSD-3, MozJPEG IJG/BSD-3, oxipng MIT | avif 8.4 MB, webp 0.9 MB, jpeg 0.5 MB, png 0.2 MB, resize 0.25 MB (unpacked; avif ships single- and multi-threaded builds) | 2025-05 (codecs), 2026-01 (resize) | yes: ES modules + Wasm | the Squoosh codecs, maintained as separate packages; one package per format, so only used formats load |
| `@img/sharp-wasm32` 0.35.6 | Apache-2.0 AND LGPL-3.0-or-later (libvips) AND MIT | 8.8 MB | 2026-11 | Node-API through emnapi; untested under Bun | fastest, best maintained, sharp's API; LGPL and the Node-API layer are the concerns |
| `wasm-vips` 0.0.20 | MIT wrapper, LGPL libvips | 12.1 MB | 2026-12 | yes | pre-1.0 API |
| `@squoosh/lib` 0.5.3 | Apache-2.0 | 12.3 MB | 2023-01 | yes | abandoned upstream |
| native `sharp` | Apache-2.0 + LGPL libvips binaries | per-platform binaries | 2026-11 | native addon | the dependency RFC 0002 chose to avoid |

(Versions, licences, sizes and dates from the npm registry on 2026-12-09.)

**Choice: jSquash**, because it is permissively licensed end to end, pure Wasm with no Node-API (the property that
let RFC 0002 avoid native binaries), split per codec (a site without PNGs never loads the PNG encoder), and uses the
same encoders Squoosh made the reference for quality per byte. Its release cadence is slower than sharp's; the risk is
contained by a small internal `Codec` interface (`decode`, `resize`, `encode(format, options)`) in
`packages/cli/src/images/codecs.ts`, so swapping in `@img/sharp-wasm32` later touches one file. SVG sources are passed
through unchanged; the existing resvg dependency stays for icons only.

### Runtime loaders (string sources)

`images.loader` decides how a **string** `src` gets a srcset (imported images and `images.public` files always use
build output):

| Loader | URLs | Format | Set up by |
| --- | --- | --- | --- |
| `'none'` (default) | none: a plain `<img>` with `width`/`height`/loading attributes | as is | — |
| `'cloudflare'` | `/_fyrqo/image?url=<src>&w=<w>&q=<q>` | negotiated from `Accept` (AVIF, WebP, original) | RFC 0003: an `images` binding in `wrangler.jsonc` (`{ "images": { "binding": "IMAGES" } }`) |
| `'vercel'` | `/_vercel/image?url=<src>&w=<w>&q=<q>` | negotiated | `adapter-vercel` writes `images` into `.vercel/output/config.json` (`packages/adapters/vercel/src/index.ts:41-55`): `sizes` = every width Fyrqo can request (`w` must be one of them), `formats: ["image/avif","image/webp"]`, `qualities`, `remotePatterns` from `images.remote` ([Build Output API](https://vercel.com/docs/build-output-api/configuration#images)) |
| `'netlify'` | `/.netlify/images?url=<src>&w=<w>&q=<q>` | negotiated (no `fm`: Netlify picks WebP or AVIF from `Accept`) | `images.remote` → `[images] remote_images` in the `netlify.toml` the adapter prints ([Netlify Image CDN](https://docs.netlify.com/build/image-cdn/overview/)) |
| a template string | e.g. `'https://img.example.com/{src}?width={w}&quality={q}'` | the CDN's | — |

Format negotiation means runtime loaders emit a single `<img srcset sizes>` (no `<picture>`).

**The Cloudflare endpoint** is a built-in route of the server (both runtimes), active when the loader is
`'cloudflare'`: it accepts only `w` from the configured widths and densities and `q` from the configured qualities
(so it can't be used to mint unbounded variants, which are billed per unique transformation), only same-origin paths
or URLs matching `images.remote`; reads local sources through the assets binding (`env.ASSETS.fetch`, RFC 0003) and
remote ones with `fetch`; and returns
`env.IMAGES.input(body).transform({ width }).output({ format, quality }).response()` with
`Cache-Control: IMAGE_RUNTIME_CACHE` and `Vary: Accept`, stored in the Workers Cache API because binding responses
are not cached automatically ([Images binding](https://developers.cloudflare.com/images/transform-images/bindings/)).
`fyrqo dev` serves it through the platform proxy (RFC 0003 §3), whose offline Images simulator supports resizing and
format. Rust: `worker` 0.9 has no Images wrapper (`Env` methods,
[docs.rs](https://docs.rs/worker/0.9.0/worker/struct.Env.html)), so `fyrqo-worker` binds the three calls it needs with
`wasm_bindgen` over `Env::get_binding` (RFC 0003's fallback accessor).

Loaders are data (a name or a template), not functions, so the Rust runtime builds the same URLs. A function loader
is not offered (it would not be portable).

### Both runtimes

- **TS.** `Image` is an ordinary component. On the server it reads `ImageSource` (or the manifest for string
  sources) and returns the markup; in an island it renders the same markup on the client (no `fetchpriority` logic
  there). Size: about 0.6 KB brotli, and only for islands that render images.
- **Rust.** `crates/fyrqo/src/image.rs` implements the same rules (`render(props, manifest, options) -> String` and
  the loader URL builders). The TSX→Rust compiler maps `Image` from `fyrqo/image` to that builtin (as it maps
  `fyrqo/fmt`, `packages/compiler/src/rust/module.ts:402-403`), and image imports become constant `Value`s
  generated from the build's job list instead of being skipped (`module.ts:385`). `images.json` is read by
  `fyrqo-server` from `dist/server` and embedded by the Worker with `include_str!` like `manifest.json`
  (`crates/fyrqo-worker/src/lib.rs:36-42`).
- **Parity.** `scripts/gen-image-fixtures.ts` writes `crates/fyrqo/tests/fixtures/image.json` from the TS
  implementation (props → HTML, loader → URL, across widths, densities, formats, SVG, priority on/off, each
  loader), the same arrangement as the `fyrqo/fmt` fixtures (`scripts/gen-fmt-fixtures.ts`); a Rust test and a TS
  test both check it. `examples/blog` gets images (a hero, a lazy gallery, a CMS-style string source), so
  `bun run e2e:rust` compares whole pages byte for byte.

### Config

`images` in `fyrqo.config.ts` (schema in `packages/cli/src/schema.ts`, docs table regenerated); the options both
runtimes need at request time (`widths`, `densities`, `formats`, `quality`, `sizesAuto`, `priority`,
`priorityMinWidth`, `loader`, `remote`) go into `AppOptions` (`packages/spec/defs/index.ts`).

| Option | Default constant (`defaults.ts`) | Value |
| --- | --- | --- |
| `images.widths` | `IMAGE_WIDTHS` | `[640, 960, 1280, 1920, 2560]` |
| `images.densities` | `IMAGE_DENSITIES` | `[1, 2]` |
| `images.formats` | `IMAGE_FORMATS` | `['avif', 'webp']` (the original format is always the fallback) |
| `images.quality.avif` / `.webp` / `.jpeg` | `IMAGE_QUALITY_AVIF` / `_WEBP` / `_JPEG` | `50` / `75` / `75` (PNG is lossless, optimized with oxipng) |
| `images.avifSpeed` | `IMAGE_AVIF_SPEED` | `6` (0 slowest/smallest … 10 fastest) |
| `images.sizes` | `IMAGE_DEFAULT_SIZES` | `'100vw'` (when neither `sizes` nor `width` is given) |
| `images.sizesAuto` | `IMAGE_SIZES_AUTO` | `true` |
| `images.priority` | `IMAGE_AUTO_PRIORITY` | `'first'` (or `false`) |
| `images.priorityMinWidth` | `IMAGE_PRIORITY_MIN_WIDTH` | `200` (CSS px) |
| `images.loader` | `IMAGE_LOADER` | `'none'` |
| `images.remote` | — | `[]` (URL patterns a runtime loader may fetch) |
| `images.public` | — | `[]` (globs under `public/` processed at build) |
| `images.jobs` | — | half the CPU cores |
| `images.cache.maxAgeDays` | `IMAGE_CACHE_MAX_AGE_DAYS` | `30` |
| — | `IMAGE_PREFIX` | `` `${ASSETS_PREFIX}img/` `` (`/_fyrqo/img/`, so the immutable header rule covers it) |
| — | `IMAGE_ENDPOINT` | `'/_fyrqo/image'` |
| — | `IMAGE_CACHE_DIR` | `'.fyrqo/cache/images'` |
| — | `IMAGE_MAX_PIXELS` | `40_000_000` |
| — | `IMAGE_RUNTIME_CACHE` | `'public, max-age=2592000'` (runtime loader responses) |

## Cost

- **Client:** 0 bytes unless an island renders `<Image>` (then ≈0.6 KB brotli, measured with `bun run size` in the PR).
  No loader script, no layout JS: everything is HTML attributes.
- **Server:** the component is string building; the manifest lookup is a map read.
- **Build time:** AVIF encoding dominates (seconds per large image per width at speed 6). The cache makes it a one-off
  per image and setting; CI should keep `.fyrqo/cache/images` between runs. Memory scales with `images.jobs`.
- **Install size:** about 10 MB of Wasm in the CLI's dependencies (mostly the AVIF encoder).
- **Maintenance:** two implementations of the markup rules, held together by fixtures; jSquash upgrades re-encode
  (by design, through the cache key).

## Alternatives

- **Always `<img srcset>` with one format, and content negotiation.** Smaller HTML, but static hosts (adapter-static,
  Pages, Netlify without functions) can't negotiate. `<picture>` works everywhere; runtime loaders use the bare
  `<img>` because their CDN negotiates.
- **AVIF only (drop WebP).** AVIF is in every current engine, so the WebP source mostly serves older Safari and
  embedded browsers; dropping it halves encode time. Kept as the default for now; open question 2.
- **Transform JSX at compile time into literal `<picture>` markup.** Saves a function call per image, but needs
  every prop to be static. A pure component over build-time data gets the same output, also for dynamic props, and
  the compiler can still constant-fold fully static uses later.
- **On-demand image endpoint for every host** (an `/_fyrqo/image` route on Bun/Node/Rust servers that encodes at
  request time). Puts Wasm codecs into server bundles and CPU into request paths. Build-time encoding plus CDN loaders
  covers the use cases without it.
- **sharp (native)**, **`@img/sharp-wasm32`**, **wasm-vips**, **Squoosh lib**: see the codec table.
- **Blur-up placeholders (LQIP / BlurHash).** Useful, but extra bytes in every page; can be a later option
  (`placeholder: 'blur'`) built on the same pipeline.

## Adoption

New and opt-in: nothing changes until an app imports `fyrqo/image`. Two small behaviour changes come with it:
image imports now return an `ImageSource` object instead of Bun's default file URL string (no documented use today,
and the Rust compiler rejects them, `module.ts:385`); and `assets.d.ts` declares image modules. `fyrqo add image` is not
needed (the codecs ship with the CLI). The starter gets one example image on its home page.

## Implementation plan

- [x] **1. Package and markup rules (TS).** New `packages/image` (`src/index.ts`: `Image`, `ImageSource`,
  `ImageProps`, `srcset`, loader URL builders; `package.json` with no dependencies, `sideEffects: false`), the
  `fyrqo/image` entry (`packages/cli/src/image-entry.ts`, `packages/cli/package.json` exports), defaults in
  `packages/config/src/defaults.ts` (+ `bun run gen`). Tests: `packages/image/test/markup.test.ts` (widths never
  upscale, densities, sizes/`auto`, SVG passthrough, formats order, attribute order, escaping), size budget entry in
  `scripts/size-check.ts`.
- [x] **2. Import plugin and types.** `packages/cli/src/images.ts` (header parsing for JPEG/PNG/WebP/AVIF/GIF/SVG,
  EXIF orientation, job table, module source), registration in `packages/cli/src/build.ts` (server and client
  builds), `assets.d.ts` image modules in `packages/cli/src/app-types.ts`. Tests: `packages/cli/test/images.test.ts`
  (dimensions for each format from tiny fixtures in `packages/cli/test/fixtures/images/`, rotated EXIF, hash
  stability), `packages/cli/test/app-types.test.ts`.
- [x] **3. Codecs and the encoder pool.** `packages/cli/src/images/codecs.ts` (`Codec` interface over jSquash),
  `packages/cli/src/images/pool.ts` (Bun workers, `images.jobs`), cache read/write and pruning; dependencies in
  `packages/cli/package.json`. First task of the PR: confirm each jSquash codec initialises under Bun from a file
  path (as `icons.ts:85-94` does for resvg). Tests: `packages/cli/test/images-encode.test.ts` (one small JPEG →
  every format and width; output decodes back at the right size; second run hits the cache; settings change misses;
  metadata stripped; `IMAGE_MAX_PIXELS` error).
- [x] **4. Priority in SSR.** Render-state flag in `packages/server/src/runtime.ts` and its use in `Image`. Tests:
  `packages/server/test/handler.test.ts` (first large image high, logo skipped, explicit `priority` disables auto,
  streamed region never first).
- [x] **5. Manifest and config.** `ImageManifest` and `AppOptions.images` in `packages/spec/defs/index.ts` (regenerate
  spec), `images` in `packages/cli/src/schema.ts` (regenerates `docs/guide/config.md`), `images.public` processing
  and `dist/server/images.json` in `packages/cli/src/build.ts`. Tests: `packages/cli/test/config.test.ts`,
  `scripts` gen check.
- [x] **6. Dev on-demand encoding.** `packages/cli/src/dev.ts` (serve `/_fyrqo/img/` misses through the pool). Tests:
  `e2e/dev.test.ts` (page markup equals the production build's; first image request encodes, second is a cache hit).
- [x] **7. Rust markup.** `crates/fyrqo/src/image.rs`, `images.json` loading in `crates/fyrqo-server` and
  `crates/fyrqo-worker` (`Build.images`), compiler mapping in `packages/compiler/src/rust/module.ts` and `emit.ts`
  (builtin `image.Image`, image imports as constants). Tests: `scripts/gen-image-fixtures.ts` +
  `scripts/image-fixtures.test.ts` + `crates/fyrqo/tests/image.rs`; `packages/compiler/test/rust.test.ts` (emitted
  code for an image import and `<Image>`); `examples/blog` images, checked by `scripts/rust-static-parity.ts` and
  `scripts/rust-parity.ts`.
- [ ] **8. Runtime loaders.** Loader URL builders (TS and Rust, in the fixtures), the `/_fyrqo/image` route for
  `'cloudflare'` in `packages/server/src/handler.ts` and `crates/fyrqo-worker/src/lib.rs` (allowlists, Cache API),
  `images` in `.vercel/output/config.json` (`packages/adapters/vercel/src/index.ts`), Netlify remote images
  (`packages/adapters/netlify/src/index.ts`). Tests: fixtures for each loader; `packages/server/test` for the
  endpoint's validation (width not allowed → 400, foreign URL → 403); `e2e/runtimes/run.ts` Cloudflare targets fetch
  a resized image through the local Images simulator; Vercel config snapshot in a new
  `packages/adapters/vercel/test/images.test.ts`.
- [x] **9. Docs and starter.** New `docs/guide/images.md` (frontmatter `section: Data & server`, next to
  `styling.md`): usage, how widths and `sizes` work, priority, loaders per host, config, cache in CI; updates to
  `docs/guide/caching.md` (`/_fyrqo/img/` is immutable), `deployment.md` (loaders per adapter), `cloudflare.md` (RFC
  0003, Images binding), `budgets.md` (images are not counted in JS budgets), `project-structure.md`
  (`.fyrqo/cache/images`); starter image in `packages/create-fyrqo/template` then
  `bun scripts/export-templates.ts ../templates`; changeset.

As built, where it differs from the plan above:

- `fyrqo/image` re-exports `@fyrqo/image` from `packages/cli/src/image.ts`; the PNG decoder that lived there (RFC
  0002) moved to `packages/cli/src/raster.ts`. The import plugin, probe and pipeline live in
  `packages/cli/src/images/` (`index.ts`, `probe.ts`, `codecs.ts`, `pool.ts`, `worker.ts`). `@fyrqo/image` depends
  only on `@fyrqo/core` (the render-state flag), `@fyrqo/config` (defaults) and `@fyrqo/spec` (types).
- No `images.json`: the `images.public` table is `AppOptions.images.public` (`options.json`), which both runtimes
  already load, so no new build file, loader or embed was needed. TS bundles get the same options through a build
  `define`.
- Priority tests are in `packages/server/test/images.test.ts`; dev on-demand encoding is tested in
  `packages/cli/test/images-encode.test.ts` rather than `e2e/dev.test.ts`.
- Step 8 shipped in part: the `'vercel'`, `'netlify'` and template URL builders (TS and Rust, in the fixtures),
  `images` in `.vercel/output/config.json`, and the Netlify `remote_images` hint. The Cloudflare `/_fyrqo/image`
  endpoint is a follow-up (below).
- Step 9 without the starter image (follow-up below); `examples/blog` has an imported hero, an SVG logo and an
  `images.public` file, checked by `scripts/rust-static-parity.ts`.

### Follow-ups

- The `'cloudflare'` loader: the `/_fyrqo/image` endpoint in `packages/server` and `crates/fyrqo-worker` (width and
  quality allowlists, `images.remote`, Cache API), with `IMAGE_ENDPOINT` and `IMAGE_RUNTIME_CACHE`, and its
  Images-simulator test in `e2e/runtimes`.
- A starter image (`packages/create-fyrqo/template`, then `bun scripts/export-templates.ts ../templates`).
- A dev warning for string sources rendered as a plain `<img>` without `width`/`height`.
- Blur or dominant-colour placeholders (non-goal here).

## Resolved questions

Decided when the RFC was accepted, choosing the simplest option that fits the repo:

1. **Default widths**: keep the fixed `[640, 960, 1280, 1920, 2560]`. Deriving widths from `sizes` would need the
   props at build time, and imports are processed before any page renders. Apps set `images.widths`.
2. **WebP in the defaults**: keep `['avif', 'webp']`. WebP is the cheaper encode and the smaller fallback for
   browsers without AVIF; `formats: ['avif']` is one line.
3. **Automatic priority**: keep `'first'` with `priorityMinWidth`, narrowed to what both runtimes can decide in one
   pass: an explicit `priority` turns the automatic choice off for the images *after* it (not anywhere in the
   document), and images in islands and in `<Suspense>`/`<Await fallback>` regions neither take nor turn off the
   automatic choice. `fetchpriority="high"` counts as `priority`.
4. **Colour management**: documented. Pixels are not converted and the ICC profile is not copied (export sRGB). A
   conversion step can sit behind the `Codec` interface later.
5. **Codecs**: jSquash, behind the `Codec` seam (`packages/cli/src/images/codecs.ts`); verified under Bun with an
   `ImageData` polyfill. The codec package versions are part of the cache key.
6. **Install size**: the codecs stay CLI dependencies, like resvg, and load only when an image is encoded.

Smaller choices made while building:

- Density descriptors pick from the already encoded widths (the smallest file at least `width × d` wide, else the
  largest), so the build never needs the display width; duplicate files are listed once.
- `loading: 'eager'` gives `loading="eager"` without `decoding`.
- Runtime loaders take their quality from a new `images.quality.loader` (`IMAGE_QUALITY_LOADER`, 75); a template
  loader gets `{src}` as given, `{w}` and `{q}`.
- GIFs always pass through unresized (jSquash has no GIF codec), like SVG; an SVG without a usable size
  (`width`/`height` in px, or a `viewBox`) is a build error.
