import type { Spec } from '#config'
import * as d from '#config/all-defaults'
import { bool, num, str, whole } from './schema-fields.ts'

export const mediaOptions: Record<string, Spec> = {
  publicAssets: {
    type: 'object',
    keys: {
      include: {
        type: 'array',
        of: { type: 'string' },
        doc: 'Globs relative to publicDir. Omit for all files, use [] for none.',
      },
      exclude: {
        type: 'array',
        of: { type: 'string' },
        doc: 'Omit matching files even when included.',
      },
    },
    doc: 'Select public files for this app in dev and build, including images.public sources. Inspect the selection with --report files.',
  },
  icon: {
    type: 'union',
    of: [
      { type: 'string' },
      {
        type: 'object',
        keys: {
          src: str('The source image: an SVG, or a PNG of at least 512×512.'),
          background: str(
            'Hex color behind the icon where it must be opaque (Apple touch, maskable and iOS icons).',
            d.ICON_BACKGROUND,
          ),
          maskablePadding: num(
            'Space around a maskable icon, per side, as a share of its size (keeps it in the safe zone).',
            d.MASKABLE_PADDING,
          ),
          appleTouchPadding: num(
            'Space around the Apple touch icon, per side, as a share of its size.',
            d.APPLE_TOUCH_PADDING,
          ),
          prefix: str(
            'URL folder the icons are served from (`favicon.ico` stays at the root, where browsers look for it).',
            d.ICONS_PREFIX,
          ),
        },
      },
    ],
    doc: "The app icon: the build makes `favicon.ico`, the Apple touch icon, the manifest icons (also maskable) and Tauri's icons from one SVG or large PNG, and adds their tags to every page (unless `app.head` has its own).",
  },
  og: {
    type: 'union',
    of: [
      { type: 'boolean' },
      {
        type: 'object',
        keys: {
          mode: {
            type: 'enum',
            values: ['render', 'files'],
            default: d.OG_MODE,
            doc: 'Draw cards or read existing local images and fill missing tags without rendering.',
          },
          missing: {
            type: 'enum',
            values: ['error', 'warn'],
            default: d.OG_MISSING,
            doc: 'Fail or warn and skip pages with missing or invalid files in files mode.',
          },
          template: str(
            'The card component (a default export taking `{ title, description, path, site, lang, width, height }`).',
            d.OG_TEMPLATE,
          ),
          site: str(
            "Origin of the site (`https://acme.dev`): the image URLs are made absolute with it, and a prerendered page has it in its `url` (`i18n.site` comes first there). Default: each page's canonical link.",
          ),
          name: str(
            'Site name on the built-in card; also cut from the end of page titles. Default: what follows the last `|`, `–` or `—` of the title.',
          ),
          logo: str('Logo on the built-in card: an SVG or PNG file.'),
          background: str('Background colour of the built-in card.'),
          foreground: str('Text colour of the built-in card.'),
          accent: str('Accent colour of the built-in card.'),
          fonts: {
            type: 'array',
            of: {
              type: 'object',
              keys: {
                path: str('TTF, OTF, WOFF or WOFF2 file, or a package path.'),
                name: str('Family name the card uses.'),
                weight: { type: 'number', doc: 'Weight, 100 to 900.' },
                style: { type: 'enum', values: ['normal', 'italic'], doc: 'Style.' },
              },
            },
            doc: 'Fonts the card uses. Default: Inter 400 and 700, with its Latin, Greek and Cyrillic letters.',
          },
          width: { type: 'number', doc: 'Image width.', default: d.OG_WIDTH },
          height: { type: 'number', doc: 'Image height.', default: d.OG_HEIGHT },
          dir: str(
            'Folder of the images in the output: the image of `/docs/routing` is served at `/og/docs/routing.png`.',
            d.OG_DIR,
          ),
        },
      },
    ],
    doc: 'Social previews and tags for prerendered pages. Use `true` to draw PNG cards or `{ mode: "files" }` to check existing images.',
  },
  pwa: {
    type: 'union',
    of: [
      { type: 'boolean' },
      {
        type: 'object',
        keys: {
          name: str('App name. Default: `name` in package.json.'),
          shortName: str('Name under the icon on a home screen. Default: `name`.'),
          description: str('What the app does.'),
          themeColor: str(
            'Hex color of the browser UI around the app (also `<meta name="theme-color">`).',
          ),
          backgroundColor: str('Hex color of the splash screen.'),
          display: {
            type: 'enum',
            values: ['fullscreen', 'standalone', 'minimal-ui', 'browser'],
            doc: 'How the installed app opens.',
            default: d.PWA_DISPLAY,
          },
          startUrl: str('The page the installed app opens.', d.PWA_START_URL),
          scope: str('The URLs that belong to the app.', d.PWA_SCOPE),
          id: str("The app's identity across manifest changes. Default: the start URL."),
          manifest: {
            type: 'record',
            of: { type: 'any' },
            doc: 'More manifest members as written in the manifest (`orientation`, `categories`, `shortcuts`, `screenshots`…).',
          },
          offline: {
            type: 'union',
            of: [
              { type: 'boolean' },
              {
                type: 'object',
                keys: {
                  fallback: str('Page shown offline for a page never visited, e.g. `/offline`.'),
                  precache: {
                    type: 'array',
                    of: { type: 'string' },
                    doc: 'Pages fetched at install, to open offline before a visit. Default: the start URL.',
                  },
                  cachePrefix: str(
                    "Name prefix of the service worker's caches. A new build deletes older caches with it, so two apps on one origin need a prefix each.",
                    d.SERVICE_WORKER_CACHE,
                  ),
                  keepPersonalPages: bool(
                    "Also keep a visitor's own pages (`Cache-Control: private`) for offline. The risk: whoever has the device can read them without signing in, until a sign-out clears them.",
                    d.PWA_KEEP_PERSONAL_PAGES,
                  ),
                  maxEntries: whole(
                    'Visited pages kept at most, and as many of the files they show. The oldest go first.',
                    d.PWA_MAX_ENTRIES,
                    0,
                  ),
                  maxBytes: whole(
                    'Bytes the visited pages take at most, and as many the files they show.',
                    d.PWA_MAX_BYTES,
                    0,
                  ),
                },
              },
            ],
            doc: 'A service worker: build files cached for good, pages from the network with the last copy offline. Not registered in dev.',
            default: d.PWA_OFFLINE,
          },
          manifestPath: str('Where the manifest is served.', d.PWA_MANIFEST_PATH),
          serviceWorker: str(
            'Where the service worker is served. A nested worker defaults to its directory for scope and start URL.',
            d.SERVICE_WORKER_PATH,
          ),
        },
      },
    ],
    doc: 'Installable and offline: a web app manifest (with the `icon` set) and a service worker. `true` for the defaults.',
  },
  images: {
    type: 'object',
    doc: '`fyrqo/image`: how imported images are encoded, and how `<Image>` renders.',
    keys: {
      widths: {
        type: 'array',
        of: { type: 'number' },
        doc: 'Widths (px) images are encoded at; never above the source width.',
        default: d.IMAGE_WIDTHS,
      },
      densities: {
        type: 'array',
        of: { type: 'number' },
        doc: 'Pixel densities offered for an image with a display `width` and no `sizes`.',
        default: d.IMAGE_DENSITIES,
      },
      formats: {
        type: 'array',
        of: { type: 'enum', values: ['avif', 'webp'] },
        doc: "Modern formats offered before the source's own format (always the fallback).",
        default: d.IMAGE_FORMATS,
      },
      quality: {
        type: 'object',
        doc: 'Encoder quality, 0–100 (PNG is lossless).',
        keys: {
          avif: num('AVIF quality.', d.IMAGE_QUALITY_AVIF),
          webp: num('WebP quality.', d.IMAGE_QUALITY_WEBP),
          jpeg: num('JPEG quality (MozJPEG).', d.IMAGE_QUALITY_JPEG),
          loader: num(
            'The quality a runtime loader asks the image CDN for.',
            d.IMAGE_QUALITY_LOADER,
          ),
        },
      },
      avifSpeed: num(
        'AVIF encoder speed: 0 (slowest, smallest) … 10 (fastest).',
        d.IMAGE_AVIF_SPEED,
      ),
      sizes: str('`sizes` when an image has neither `sizes` nor `width`.', d.IMAGE_DEFAULT_SIZES),
      sizesAuto: bool(
        'Lazy images get `sizes="auto, …"`, so supporting browsers use the laid-out width.',
        d.IMAGE_SIZES_AUTO,
      ),
      priority: {
        type: 'enum',
        values: ['first', false],
        doc: '`first`: the first large image of each document (outside islands and Suspense) gets `fetchpriority="high"`. `false`: only images with `priority`.',
        default: d.IMAGE_AUTO_PRIORITY,
      },
      priorityMinWidth: num(
        'Display width (CSS px) an image needs to be chosen as the priority image.',
        d.IMAGE_PRIORITY_MIN_WIDTH,
      ),
      loader: str(
        "How a string `src` gets a srcset: `'none'`, `'vercel'`, `'netlify'`, `'cloudflare'`, or a URL template with `{src}`, `{w}` and `{q}`.",
        d.IMAGE_LOADER,
      ),
      remote: {
        type: 'array',
        of: { type: 'string' },
        doc: 'Remote URL patterns a runtime loader may fetch (Vercel `remotePatterns`, Netlify `remote_images`).',
      },
      public: {
        type: 'array',
        of: { type: 'string' },
        doc: 'Globs under `public/` encoded at build, for `<Image src="/photos/a.jpg">`.',
      },
      jobs: num(
        'Encoder workers, each with one picture at a time. Default: half the CPU cores, and no more than the free memory holds.',
      ),
      maxPixels: num(
        'Largest source image accepted, in pixels (width × height). A larger one fails the build: it guards against decompression bombs and running out of memory.',
        d.IMAGE_MAX_PIXELS,
      ),
      cache: {
        type: 'object',
        doc: 'The encoded-image cache, `cache/images` in `workDir`.',
        keys: {
          maxAgeDays: num(
            'Cached files no build used for this many days are deleted.',
            d.IMAGE_CACHE_MAX_AGE_DAYS,
          ),
        },
      },
    },
  },
}

export const cssOptions: Spec = {
  type: 'object',
  doc: 'How the stylesheets are written. The dev server gives a page the same ones, unminified.',
  keys: {
    fontFallbacks: {
      type: 'union',
      of: [
        { type: 'enum', values: [false] },
        {
          type: 'record',
          of: {
            type: 'object',
            keys: {
              local: str('Installed font name.'),
              sizeAdjust: num('Scale in percent.'),
              ascentOverride: num('Ascent in percent.'),
              descentOverride: num('Descent in percent.'),
              lineGapOverride: num('Line gap in percent.'),
            },
          },
        },
      ],
      default: d.CSS_FONT_FALLBACKS,
      doc: 'Local fallback names mapped to { local, sizeAdjust?, ascentOverride?, descentOverride?, lineGapOverride? }. All metrics are percentages.',
    },
    split: {
      type: 'enum',
      values: [false, true, 'layout'],
      doc: "`false` links one app stylesheet. `true` shares common styles and adds a sheet per route. `'layout'` also reuses ordered layout styles across pages with different CSS. The client router loads new sheets before swapping.",
      default: d.CSS_SPLIT,
    },
    shared: num(
      `Files used by more than this fraction of routes become shared. App, root layout, boundary and loading styles always stay shared. Layout mode defaults to ${d.CSS_LAYOUT_SHARED}, which shares only those. Set 0 to share every file.`,
      d.CSS_SHARED,
    ),
    warnConflicts: bool(
      'With `split`: warn when two files that set the same property of a selector reach a page in another order than one stylesheet had them.',
      d.CSS_WARN_CONFLICTS,
    ),
    missing: {
      type: 'enum',
      values: ['warn', 'error', false],
      doc: "A prerendered page uses a class whose rules only other routes load, with `split` or in another service. `'warn'` names the class, its stylesheet, the component and the page, `'error'` also stops the build.",
      default: d.CSS_MISSING,
    },
    transpile: bool(
      '`false` keeps modern CSS syntax. `true` asks Bun to target Chrome 80 and Safari 14. Available transforms depend on the Bun version. See the styling guide for fallbacks.',
      d.CSS_TRANSPILE,
    ),
    minify: bool('Drop comments and spare whitespace from production stylesheets.', d.CSS_MINIFY),
  },
}
