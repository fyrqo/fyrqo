/**
 * Defaults for the build of an app's crates, static hosting, the workers of one server, the Rust server, Deno,
 * Cloudflare (`fyrqo/adapters/cloudflare`, RFC 0003), AWS Lambda, Vercel, Tauri and browser extensions.
 * Imported directly (`#config/defaults-<area>`), not re-exported.
 */

/** The variable that tells Fyrqo's Rust macros where the build lists what it found in the app's crates. */
export const ENV_RUST_FOUND = 'FYRQO_RUST_FOUND'

/** Static adapter's publish folder under `outDir`, shared with local preview. */
export const STATIC_DIR = 'static'
/** Where a build says its pages are when the config does not name the site's address (`i18n.site`, `og.site`). */
export const PRERENDER_ORIGIN = 'http://localhost'

// What the workers of one server tell each other
/**
 * What a server with several workers tells each of them: its process id. A worker passes what it has to say only to
 * the process that started it with this (another process manager would not know the messages).
 */
export const ENV_SUPERVISOR = 'FYRQO_SUPERVISOR'
/** Bun's own setting: how many `fetch` calls of a process run at once, 256 without it. It reads this as it starts. */
export const BUN_FETCHES_ENV = 'BUN_CONFIG_MAX_HTTP_REQUESTS'
/** The most that Bun takes for it. */
export const BUN_FETCHES = 65_336
/** New connections the system keeps for a server that has not taken them yet: as many as the system itself allows. */
export const LISTEN_BACKLOG = 2_147_483_647
/** Milliseconds until a server touches its files in the folder for temporary ones again, which many systems empty by age. */
export const FILES_TOUCHED_EVERY = 3_600_000

/**
 * Sockets that each Node process opens for a port, on Linux. It takes one new connection from each in a turn of its event
 * loop. With 3,000 visitors at once, the slowest 1% waited 3 seconds with one socket, 0.5 with 32 and 0.4 with 128.
 */
export const LISTEN_SOCKETS = 128

/** The first Node whose servers can share a port by themselves (`reusePort`). */
export const LISTEN_SOCKETS_NODE = '23.1'
/** Milliseconds a worker waits for the others to take in what it tells them (a page was revalidated). */
export const WORKER_TELL_TIMEOUT = 1000
/** Milliseconds from one message about an `app` store to the next, between the workers of one machine. */
export const WORKER_STORE_INTERVAL = 50
/** Milliseconds from one message about all changed `app` stores of a worker to the next. */
export const WORKER_CHANGES_INTERVAL = 10

// Long calculations beside a JavaScript server (RFC 0052)
/** The Unix socket of a process beside the workers, in its environment. */
export const ENV_ASIDE = 'FYRQO_ASIDE'
/** The event loop of a worker is this many milliseconds late: something calculates there. */
export const ASIDE_LATE = 25
/** Milliseconds that a worker watches which routes it answers, after its event loop was late. */
export const ASIDE_WATCH = 10_000
/** Milliseconds of processor time from which an answer is a long calculation. A small answer takes a hundredth of it. */
export const ASIDE_LONG = 10
/** So many quick answers in a row bring a route back to the workers. */
export const ASIDE_ANSWERS = 20
/** Milliseconds that a trial has a process beside the workers for itself, at most. */
export const ASIDE_HOLD = 1000
/** Milliseconds until a route that was found quick may be tried again. */
export const ASIDE_AGAIN = 300_000
/** Milliseconds without a request after which a process beside the workers ends. */
export const ASIDE_IDLE = 300_000
/** Milliseconds between two calls of such a process for one more. */
export const ASIDE_WANT = 1000
/** By how much its priority is lower (`nice`): small answers come first, and a machine with room gives it all. */
export const ASIDE_PRIORITY = 5
/**
 * Milliseconds in which a signal may still reach the main process after it ended a worker that starts. It goes to all
 * processes of a group at once, and a busy machine may tell of the worker's end first.
 */
export const SIGNAL_WAIT = 250
/** The longest change of an `app` store, in characters, that goes to the other workers without `sync: true`. */
export const WORKER_STORE_SIZE = 65_536
/** The `app` stores whose latest changes each worker keeps, for the workers and the stores that start later. */
export const WORKER_STORES = 1000

// The Rust server
/**
 * HTTP/3: milliseconds without a word of a client after which a stop closes its connection. A client acknowledges what
 * arrives, so one that says nothing has its answers, or is gone.
 */
export const HTTP3_SILENCE = 2_000
/** Milliseconds between two lines in the log on connections that it can't accept. */
export const ACCEPT_LOG_MS = 60_000

/** How many errors that nobody caught or awaited a TypeScript server tells of in `UNCAUGHT_WINDOW`; it counts the rest. */
export const UNCAUGHT_TOLD = 100
/** Milliseconds from the first such error until the next hundred are told. */
export const UNCAUGHT_WINDOW = 10_000

/** How often (ms) a WebSocket on Deno is asked whether its client has taken something, while a message waits for that. */
export const DENO_DRAIN_INTERVAL = 20

// Cloudflare (fyrqo/adapters/cloudflare; RFC 0003)
/** `workers` (Workers with static assets) or `pages`. */
export const CLOUDFLARE_TARGET = 'workers' as const
/** Output directory under `outDir`. */
export const CLOUDFLARE_DIR = 'cloudflare'
/** The app's Wrangler config, looked up in Wrangler's own order. */
export const CLOUDFLARE_CONFIG_FILES = ['wrangler.json', 'wrangler.jsonc', 'wrangler.toml']
/** The Workers compatibility date Fyrqo's output is tested at; an older app date is raised to it. */
export const CLOUDFLARE_COMPATIBILITY_DATE = '2026-12-01'
/** Flags the output needs: `nodejs_compat` for `AsyncLocalStorage` (streaming islands). */
export const CLOUDFLARE_COMPATIBILITY_FLAGS = ['nodejs_compat']
/** Binding name of the Worker's static assets. */
export const CLOUDFLARE_ASSETS_BINDING = 'ASSETS'
/** Static files first, as on every other Fyrqo host (`'routes'` lists the routes, `true` runs the Worker for everything). */
export const CLOUDFLARE_RUN_WORKER_FIRST = false
/** `/about/` redirects to `/about`, the router's own trailing-slash policy. */
export const CLOUDFLARE_HTML_HANDLING = 'drop-trailing-slash'
/** A missing file reaches the Worker, which renders `+404`. */
export const CLOUDFLARE_NOT_FOUND_HANDLING = 'none'
/** Files in `public/` that a host reads itself and does not serve: Apache, GitHub Pages, Cloudflare. */
export const HOST_DOT_FILES: readonly string[] = ['.htaccess', '.nojekyll', '.assetsignore']
/** Cloudflare's limit on `run_worker_first` patterns and `_routes.json` rules. */
export const CLOUDFLARE_ROUTE_RULES_MAX = 100
/** Cloudflare's limit on the characters of one such rule. */
export const CLOUDFLARE_ROUTE_RULE_LENGTH = 100
/** Cloudflare's limit on the rules of a `_headers` file: it skips the rest without a word. */
export const CLOUDFLARE_HEADER_RULES_MAX = 100
/**
 * Headers Vercel's CDN adds to a static file itself (not to a function's response). Its routes can set a header
 * and cannot take one away, so the `headers` config cannot remove these from static files.
 */
export const VERCEL_STATIC_HEADERS = [
  'accept-ranges',
  'access-control-allow-origin',
  'age',
  'cache-control',
  'content-disposition',
  'etag',
  'last-modified',
]
/** Realtime channels on Workers: in a Durable Object (rooms span isolates) or per isolate. */
export const CLOUDFLARE_REALTIME = 'durable-object' as const
/** The Durable Object class and binding that host channels (a stable name: renaming a class needs a migration). */
export const CLOUDFLARE_CHANNELS_CLASS = 'FyrqoChannels'
export const CLOUDFLARE_CHANNELS_BINDING = 'FYRQO_CHANNELS'
/** Keep local binding data (KV, D1, R2…) in `.wrangler/state` across dev restarts, shared with `wrangler dev`. */
export const CLOUDFLARE_DEV_PERSIST = true
/** Cloudflare's Worker size limit on the free plan (gzip); the Rust Worker build warns past it. */
export const CLOUDFLARE_WORKER_MAX_GZIP = 3 * 1024 * 1024

/**
 * AWS Lambda: ms before the function's timeout at which it stops waiting for the work after the answer (`ctx.defer`,
 * jobs) and answers, so slow work never costs a visitor the answer.
 */
export const LAMBDA_ANSWER_MARGIN = 500

/** Tauri on Android with the Rust runtime: the 501 of a request that sends data, and what a build for Android prints. */
export const TAURI_ANDROID_BODY =
  "Android's WebView does not pass on the body of a request, so forms, actions and API calls that send data do not work in the Android app."

// Browser extensions (fyrqo/extension; RFC 0047)
/** Output folder under `outDir`: one folder and one zip for each browser. */
export const EXTENSION_DIR = 'extension'
/** `assetsPrefix` of an extension: Chrome keeps names that start with `_` for itself. */
export const EXTENSION_ASSETS_PREFIX = '/fyrqo/'
/** The browsers an extension is built for. */
export const EXTENSION_BROWSERS = ['chrome', 'firefox'] as const
/** The longest `name` and `description` the browsers and their stores take, in characters. */
export const EXTENSION_NAME_MAX = 75
export const EXTENSION_DESCRIPTION_MAX = 132

/** Vercel's Node launcher for opt-in prerender functions. */
export const VERCEL_ISR_RUNTIME = 'nodejs22.x'

/** Package `exports` conditions of Workers. `browser` and `default` come after them, as in Wrangler. */
export const CLOUDFLARE_CONDITIONS = ['workerd', 'worker']
/** The same for Vercel's Edge runtime. */
export const VERCEL_EDGE_CONDITIONS = ['edge-light', 'worker']
/** The Node modules Vercel's Edge runtime has. */
export const VERCEL_EDGE_MODULES = ['assert', 'async_hooks', 'buffer', 'events', 'util']
/** Node modules it does not have that Bun has as plain JavaScript: they are bundled into the function. */
export const VERCEL_EDGE_BUNDLED = [
  'constants',
  'os',
  'path',
  'punycode',
  'querystring',
  'string_decoder',
  'timers',
  'tty',
  'url',
]

/** Milliseconds that a new connection has for its first request, before it makes room for another one like an idle one. */
export const CONNECTION_FIRST = 1000

/** A file, or a part of one, up to this size is read at once. A larger one goes out in pieces, as the visitor takes them. */
export const STATIC_AT_ONCE_BYTES = 65_536
/** Milliseconds to open and read a file at once, while nothing else runs. One that takes longer is late. */
export const DISK_LATE_MS = 2
/** So many late files make the disk a slow one, whose files are read off the event loop. */
export const DISK_LATE_FILES = 3
/** Late files count together while fewer than this come in time between them. */
export const DISK_LATE_WITHIN = 4
/** Milliseconds until a slow disk is tried again, with one file. */
export const DISK_LATE_PAUSE = 5_000
