/**
 * Defaults for icons, responsive images, the web app manifest and link preview images. Imported directly
 * (`#config/defaults-<area>`), not re-exported.
 */

// App icons (`icon` in the config): every size is made from one source image
/** Where the generated icons are served (`favicon.ico` stays at the root, where browsers look for it). */
export const ICONS_PREFIX = '/icons/'
/** The sizes inside `favicon.ico`. */
export const FAVICON_SIZES = [16, 32, 48] as const
/** `apple-touch-icon.png`: iOS home screens (opaque, on the icon background). */
export const APPLE_TOUCH_ICON_SIZE = 180
/** PNG icons listed in the web app manifest, each also as a maskable icon. */
export const PWA_ICON_SIZES = [192, 512] as const
/** Background behind transparent parts where an icon must be opaque (Apple, maskable). */
export const ICON_BACKGROUND = '#ffffff'
/** Space around a maskable icon, per side, as a share of its size: keeps it inside the safe zone (the middle 80%). */
export const MASKABLE_PADDING = 0.1
/** Space around the Apple touch icon, per side, as a share of its size. */
export const APPLE_TOUCH_PADDING = 0
/** Smallest PNG source accepted, in pixels per side (an SVG is drawn at every size). */
export const ICON_MIN_SOURCE = 512
/** A browser extension's PNG icons: those Chrome and Firefox name, and the stores' one (128). */
export const EXTENSION_ICON_SIZES = [16, 32, 48, 96, 128] as const
/** Tauri desktop icons in `src-tauri/icons`: PNG sizes (`128x128@2x.png` is 256), and the sizes in `icon.ico` and `icon.icns`. */
export const TAURI_ICON_SIZES = [32, 128, 256, 512] as const
export const TAURI_ICO_SIZES = [16, 24, 32, 48, 64, 256] as const
export const TAURI_ICNS_SIZES = [16, 32, 64, 128, 256, 512, 1024] as const

// Responsive images (`images` in the config, `fyrqo/image`; RFC 0005)
/** Widths (px) every imported image is encoded at, never above the source's own width. */
export const IMAGE_WIDTHS = [640, 960, 1280, 1920, 2560]
/** Pixel densities offered for an image with a fixed display `width` and no `sizes`. */
export const IMAGE_DENSITIES = [1, 2]
/** Modern formats offered before the source's own format (which is always the fallback). */
export const IMAGE_FORMATS = ['avif', 'webp']
export const IMAGE_QUALITY_AVIF = 50
export const IMAGE_QUALITY_WEBP = 75
export const IMAGE_QUALITY_JPEG = 75
/** The quality a runtime loader asks the image CDN for. */
export const IMAGE_QUALITY_LOADER = 75
/** AVIF encoder speed: 0 slowest and smallest … 10 fastest. */
export const IMAGE_AVIF_SPEED = 6
/** `sizes` when an image has neither `sizes` nor `width`. */
export const IMAGE_DEFAULT_SIZES = '100vw'
/** Lazy images get `sizes="auto, …"`: browsers that support it use the laid-out width. */
export const IMAGE_SIZES_AUTO = true
/** `'first'`: the first large image of a document gets `fetchpriority="high"`; `false`: only `priority` does. */
export const IMAGE_AUTO_PRIORITY = 'first' as const
/** Display width (CSS px) an image needs to be chosen automatically as the priority image. */
export const IMAGE_PRIORITY_MIN_WIDTH = 200
/** How a string `src` gets a srcset: `'none'`, `'vercel'`, `'netlify'`, `'cloudflare'` or a URL template. */
export const IMAGE_LOADER = 'none'
/** Encoded images not used by a build for this many days are deleted from the cache. */
export const IMAGE_CACHE_MAX_AGE_DAYS = 30
/** Largest source accepted, in pixels (decompression bombs, and memory on small machines). */
export const IMAGE_MAX_PIXELS = 40_000_000
/** Memory of an encoder worker, by measurement: its codecs, and what each pixel of the picture in it takes. */
export const IMAGE_WORKER_BYTES = 100_000_000
export const IMAGE_WORKER_PIXEL_BYTES = 45

// Progressive web app (`pwa` in the config)
export const PWA_MANIFEST_PATH = '/manifest.webmanifest'
export const PWA_DISPLAY = 'standalone'
export const PWA_START_URL = '/'
export const PWA_SCOPE = '/'
/** Cache pages and build files in a service worker, so the app opens offline. */
export const PWA_OFFLINE = true
/** Keep a visitor's own pages for offline too: off, as whoever has the device could read them without signing in. */
export const PWA_KEEP_PERSONAL_PAGES = false
/** Visited pages a service worker keeps at most, and as many of the files they show. */
export const PWA_MAX_ENTRIES = 100
/** Bytes those pages may take, and as many those files: 25 MB. */
export const PWA_MAX_BYTES = 25_000_000
export const SERVICE_WORKER_PATH = '/sw.js'
/** Name prefix of the service worker's caches: older ones with it are deleted when a new build activates. */
export const SERVICE_WORKER_CACHE = 'fyrqo-'

// Link preview images (`og` in the config; RFC 0008)
/** Draw previews when enabled unless the app supplies prebuilt files. */
export const OG_MODE = 'render'
/** Fail on missing or invalid local previews in file mode. */
export const OG_MISSING = 'error'
/** Width and height of a preview image: the size Open Graph and X/Twitter large cards show without cropping. */
export const OG_WIDTH = 1200
export const OG_HEIGHT = 630
/** Folder of the generated images in the client output: `/og/docs/routing.png`. */
export const OG_DIR = 'og'
/** The card component, when the app has one; otherwise the built-in card is used. */
export const OG_TEMPLATE = 'src/og.tsx'
