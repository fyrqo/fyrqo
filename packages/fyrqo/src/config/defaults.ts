/**
 * Every Fyrqo default, in one place. Each one is an option somewhere: change it in
 * `fyrqo.config.ts`, a CLI flag or an environment variable, never here.
 * Named constants (not one object) so browser bundles only keep what they use.
 * The Rust runtime mirrors these values; a parity test keeps them identical.
 */

// Project layout
export const SRC_DIR = 'src'
export const OUT_DIR = 'dist'
export const PUBLIC_DIR = 'public'
/** Route files (`+page.tsx`, `+server.ts`, …), a folder in `srcDir`. */
export const ROUTES_DIR = 'routes'
/** Local contracts, inside the source folder. */
export const CONTRACTS_DIR = 'contracts'
/** API prefix for new projects. Existing apps keep their own routing choices. */
export const STARTER_API_DIR = 'api'
/** Include this app when explicitly synchronizing a workspace. */
export const WORKSPACE_TYPES = true
/** Realtime channels, one module each, a folder in `srcDir`. */
export const CHANNELS_DIR = 'channels'
/** The middleware module in `srcDir`, without its extension (`hooks.ts` or `hooks.js`). */
export const HOOKS_FILE = 'hooks'
/**
 * Fyrqo's work folder, relative to the app root: generated declarations (`types/`), the generated Rust (`rust/`),
 * caches and the dev server's files. Git-ignored. The names inside are fixed; the folder moves as a whole.
 */
export const WORK_DIR = '.fyrqo'
/** The variable that tells Fyrqo's Rust macros where the work folder is, when it is not `.fyrqo`. */
export const ENV_WORK_DIR = 'FYRQO_WORK_DIR'

// Typed routes (`routes` in the config)
/** Write `.fyrqo/types/routes.d.ts`, and `.fyrqo/rust/routes.rs` when the app has a crate. */
export const ROUTE_TYPES = true
/** `PageProps<'/x'>` (or `LayoutProps`, `RequestContext`) in a route file naming another route: `'error'`, `'warn'` or `false`. */
export const ROUTE_ID_CHECK = 'error' as const
/** A query string that fails the route's `search` schema: `'defaults'` (drop the bad keys, apply defaults) or `'400'` (problem response). */
export const INVALID_SEARCH = 'defaults' as const

// Runtime matrix
export const RUNTIME = 'ts' as const
export const RUST_CRATE = 'server'
/** Cargo target dir shared by every project, so crates compile once (`~` is the home dir). */
export const RUST_TARGET_DIR = '~/.cache/fyrqo/cargo-target'
/** Name of the native server binary in `dist/server`. */
export const RUST_BINARY = 'app'
/** Build the Rust runtime with optimizations (`cargo build --release`). */
export const RUST_RELEASE = true
/** Base image of the Dockerfile adapter-rust writes (glibc, no shell). */
export const RUST_DOCKER_IMAGE = 'gcr.io/distroless/cc-debian12'
/**
 * The user the Dockerfile adapter-rust writes runs the binary as: distroless's `nonroot` (65532), as numbers so
 * Kubernetes' `runAsNonRoot` can check it, and any image runs it without a passwd entry.
 */
export const RUST_DOCKER_USER = '65532:65532'
/** The `worker` crate (workers-rs) the Cloudflare Rust Worker is built with, and its features. */
export const RUST_WORKER_CRATE = '0.9'
export const RUST_WORKER_FEATURES = ['http', 'd1', 'queue']

/** Queue, cron, email and tail handlers and Durable Object classes, under `srcDir`. */
export const WORKER_ENTRY = 'worker.ts'
/** Key prefix of cached responses in a shared KV cache (`app.cache.store.prefix`). */
export const CACHE_KV_PREFIX = 'cache:'

// Environment variables that override options at deploy time
/** Deploy-time route lists, comma-separated base paths: they narrow `backend.routes`, never widen it. */
export const ENV_ROUTES_INCLUDE = 'FYRQO_ROUTES_INCLUDE'
export const ENV_ROUTES_EXCLUDE = 'FYRQO_ROUTES_EXCLUDE'
export const ENV_RUNTIME = 'FYRQO_RUNTIME'
export const ENV_STAGE = 'FYRQO_ENV'
export const ENV_PORT = 'PORT'
export const ENV_HOST = 'HOST'
/** Deploy-time TLS: the certificate chain and its key, PEM file paths (`server.tls`). */
export const ENV_TLS_CERT = 'FYRQO_TLS_CERT'
export const ENV_TLS_KEY = 'FYRQO_TLS_KEY'

/** Default CLI build output. */
export const BUILD_REPORT = 'routes'

// Servers
/** Dev server port: "FYRQ" on a phone keypad. Preview uses the next one. */
export const DEV_PORT = 3977
/** Group the truncate, write and rename notifications of one editor save across event loop turns. */
export const DEV_BATCH_MS = 8
/** How many ports dev/preview try when the port is taken. */
export const PORT_ATTEMPTS = 20
/** Bind one loopback address. A second address behind localhost can silently mask a busy port. */
export const PREVIEW_HOST = '127.0.0.1'
/** Production server port when neither the option nor `$PORT` is set. */
export const SERVER_PORT = 3000
export const SERVER_HOST = '0.0.0.0'

// Fyrqo Server (@fyrqo/serve and the Rust fyrqo-server)
/** Largest request body accepted, in bytes (413 above it). */
export const BODY_LIMIT = 10 * 1024 * 1024
/** Count decoded fields, including packed values, independently of the unary RPC byte limit. */
export const RPC_MAX_VALUES = 65_536
/** Maximum bytes of headers per file or text field in a typed multipart form. */
export const MULTIPART_HEADERS = 16 * 1024
/** Milliseconds a client may take to send the request headers (slowloris protection). */
export const HEADERS_TIMEOUT = 30_000
/** Milliseconds a client may take to send the whole request. */
export const REQUEST_TIMEOUT = 60_000
/** Rust: requests that may change something, run at once for one connection. As many as HTTP/2 has open. */
export const CONNECTION_RUNS = 200
/** Rust, HTTP/3: bytes of a request's headers, decoded. More is a 431. HTTP/2 takes 16 KB there. */
export const HTTP3_HEADER_BYTES = 65_536
/** Rust, HTTP/3: header blocks the server reads at once from one connection. The others wait, in `HEADERS_TIMEOUT`. */
export const HTTP3_HEADERS_AT_ONCE = 8
/** Rust, HTTP/3: bytes one connection may send, over all its requests, before the server has read them. */
export const HTTP3_RECEIVE_BYTES = 8 * 1024 * 1024
/** Seconds an idle keep-alive connection stays open. */
export const KEEP_ALIVE_TIMEOUT = 5
/** Milliseconds between two reads of a request's body once it is answered; after more, the rest is dropped (Node). */
export const BODY_READ_PAUSE = 1000
/** Family the reverse proxy supplies when trust is enabled. */
export const FORWARDED_HEADERS = 'x-forwarded'
/** Whether the site's host is the one in `X-Forwarded-Host`. A visitor can send it through a proxy that does not know it. */
export const FORWARDED_HOST = false
/** Upper bound on fragmentation independent of the message byte count. */
export const WEBSOCKET_FRAGMENTS = 1024
/** Seconds a WebSocket's client may be silent before it is let go, as with `Bun.serve`. A ping asks it before. */
export const WEBSOCKET_IDLE_TIMEOUT = 120
/** How many run requests in parallel (RFC 0026): `'auto'` is every core the process may use. */
export const SERVER_WORKERS = 'auto' as const
/** The part of the machine's CPU the server leaves free: above `1 - reserve`, new requests wait. */
export const SERVER_RESERVE = 0.1
/** Requests that may wait while the server is at its limit; past it, 503 with `Retry-After`. */
export const SERVER_QUEUE = 1024
/** Overrides `server.workers` where the server runs, as `PORT` does the port. */
export const ENV_WORKERS = 'FYRQO_WORKERS'
/** `server.reserveInterval`: milliseconds between two measurements of the CPU the server uses, for the reserve. */
export const CAPACITY_INTERVAL = 1000
/** The server is busy and answers nobody for this long (ms) at a stretch: half as many requests run from then on. */
export const CAPACITY_LATE = 100
/**
 * How long (ms) the event loop of a TypeScript server goes without a turn for work that waits for nothing: statements
 * in a row, the next requests of a server at its limit.
 */
export const LOOP_TURN = 10
/** `server.retryAfter`: `Retry-After` seconds of the 503 a full queue answers. */
export const CAPACITY_RETRY_AFTER = 1
/**
 * `server.restartDelay`: milliseconds before a TypeScript worker process that died is started again, and before an
 * `init` that failed is tried again the first time.
 */
export const WORKER_RESTART_DELAY = 1000
/** The longest pause between two tries of an `init` that keeps failing: each pause is twice the one before. */
export const INIT_RETRY_MAX = 30_000
/** `Retry-After` seconds of the 503 a server answers while `init` or `onStart` has not worked. */
export const START_RETRY_AFTER = 5
// Outbound HTTP: `fetch` in server code (RFC 0025, `server.fetch`)
/** Milliseconds a whole exchange may take (redirects and reading the body included), unless its `signal` ends it sooner. */
export const FETCH_TIMEOUT = 10_000
/** Bytes `text()` and `json()` read into memory, after decompression. */
export const FETCH_RESPONSE_BYTES = 5 * 1024 * 1024
/** Redirects one call follows; one more fails it. */
export const FETCH_REDIRECTS = 5
/** Calls to one origin at a time (on HTTP/1.1, a connection each); further calls wait their turn. */
export const FETCH_CONNECTIONS_PER_HOST = 64
/** Idle connections to one origin the Rust server keeps for reuse. */
export const FETCH_IDLE_PER_HOST = 16
/** Milliseconds the Rust server keeps an idle connection. */
export const FETCH_IDLE_MS = 90_000
/** `User-Agent` of the Rust server's calls that set none (Bun, Node and Deno send their own). */
export const FETCH_USER_AGENT = 'fyrqo'
/** `Accept-Encoding` of the Rust server's calls that set none: the encodings it decodes. */
export const FETCH_ACCEPT_ENCODING = 'gzip, deflate, br'
/** Milliseconds in-flight requests get to finish on shutdown before connections are closed. */
export const SHUTDOWN_TIMEOUT = 10_000
/**
 * Milliseconds of `SHUTDOWN_TIMEOUT` that are kept from what still works (half of a timeout below two seconds): in them
 * the jobs that were cut off go back to the queue, and `onStop` runs.
 */
export const SHUTDOWN_RESERVE = 1_000
/** Milliseconds between two looks, during a stop, at the answers that still go out. */
export const SHUTDOWN_LOOK = 20
/** `server.tls.http3`: HTTP/3 next to HTTP/1.1 and HTTP/2 where the server has it. Off unless asked for (RFC 0031). */
export const TLS_HTTP3 = false
/** `server.tls.reload`: seconds between checks for a renewed certificate (`0`: never). */
export const TLS_RELOAD = 60
/** `server.tls.selfSignedDays`: how long a self-signed certificate (`tls: true`) is valid. */
export const TLS_SELF_SIGNED_DAYS = 90
/** Where a self-signed certificate and its key are kept, a folder of the work folder (`.fyrqo/tls`). */
export const TLS_SELF_SIGNED_DIR = 'tls'
/** `server.tls.clientCert` once `clientCa` is set: a handshake without a certificate it signed is refused. */
export const TLS_CLIENT_CERT = 'require' as const
/** `server.tls.altSvcMaxAge`: how long `Alt-Svc` tells browsers HTTP/3 stays available, in seconds. */
export const ALT_SVC_MAX_AGE = 86_400
export const SHUTDOWN_SIGNALS = ['SIGTERM', 'SIGINT'] as const
/**
 * Milliseconds after a Ctrl+C from which the next one ends the server at once. Sooner, it is the same key press: a
 * process gets it from the terminal and from the command that started it.
 */
export const SHUTDOWN_AGAIN = 500
/** Health check path, when `health` is enabled. */
export const HEALTH_PATH = '/_fyrqo/health'
/** Readiness check path, when `health` is enabled: 503 until the app's `init` hook has finished. */
export const READY_PATH = '/_fyrqo/ready'
/** Prometheus metrics path, when `metrics` is enabled. */
export const METRICS_PATH = '/_fyrqo/metrics'
/** Upper bounds, in seconds, of the request duration histogram's buckets (Prometheus' usual ones). */
export const METRICS_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10] as const
/** When this environment variable is set, the metrics endpoint wants `Authorization: Bearer <its value>`. */
export const METRICS_TOKEN_ENV = 'FYRQO_METRICS_TOKEN'
/** Memory readings path, when `profile` is enabled. */
export const PROFILE_PATH = '/_fyrqo/profile'
/** When set, the profile endpoint wants `Authorization: Bearer <its value>`, and heap and CPU profiles are served outside `dev`. */
export const PROFILE_TOKEN_ENV = 'FYRQO_PROFILE_TOKEN'
/** Seconds a CPU profile samples when the request names none (`?cpu`). */
export const PROFILE_CPU_SECONDS = 5
/** `server.profile.cpuMaxSeconds`: the longest CPU profile one request may ask for (`?cpu=<seconds>`; RFC 0017 bounds). */
export const PROFILE_CPU_MAX_SECONDS = 60
/** Microseconds between two samples of a CPU profile: V8's own default, and 1 kHz for the Rust profiler. */
export const PROFILE_CPU_SAMPLE_US = 1000
/** Where spans and metrics go when `telemetry` is on and no endpoint is set: a collector on this machine (OTLP/HTTP). */
export const OTLP_ENDPOINT = 'http://localhost:4318'
/** Milliseconds between sends of spans and metrics to the collector. */
export const OTLP_INTERVAL = 5_000
/** Maximum time in milliseconds a collector may hold an export request open. */
export const OTLP_SEND_TIMEOUT = 10_000
/** `server.telemetry.stopTimeout`: milliseconds a stop waits at most for the last send, after `onStop`. */
export const OTLP_STOP_TIMEOUT = 2_000
/** The answers after which OTLP/HTTP sends the same data again; any other error loses it. */
export const OTLP_RETRY_STATUSES = [408, 429, 502, 503, 504]
/** The longest text (characters) that a span says of a request: the visitor writes its path, host and user agent. */
export const OTLP_TEXT = 512
/** After a failed send without `Retry-After`: the first pause's ceiling (ms), doubled for each failure in a row. */
export const OTLP_RETRY_DELAY = 1_000
/** The highest ceiling (ms). */
export const OTLP_RETRY_MAX_DELAY = 30_000
/** Delay before retrying a failed socket accept, in milliseconds. */
export const ACCEPT_RETRY_MS = 100
/** Maximum expanded size of a portable string operation (UTF-16 units for padding, bytes for repetition). */
export const PORTABLE_STRING_LIMIT = 16_777_216
/** `server.telemetry.batch`: spans per request to the collector. */
export const OTLP_BATCH = 512
/** `server.telemetry.queue`: spans held while the collector is slow or away; the oldest go first past this. */
export const OTLP_QUEUE = 2_048
/** `service.name` when neither `telemetry.serviceName` nor `OTEL_SERVICE_NAME` is set. */
export const TELEMETRY_SERVICE_NAME = 'fyrqo-app'
/** Share of new traces recorded (a trace continued from `traceparent` keeps its caller's choice). */
export const TELEMETRY_SAMPLE = 1
/** The OpenTelemetry environment variables `telemetry` reads, as every OpenTelemetry SDK does. */
export const OTEL_ENDPOINT_ENV = 'OTEL_EXPORTER_OTLP_ENDPOINT'
export const OTEL_SERVICE_NAME_ENV = 'OTEL_SERVICE_NAME'
export const OTEL_HEADERS_ENV = 'OTEL_EXPORTER_OTLP_HEADERS'
export const OTEL_RESOURCE_ATTRIBUTES_ENV = 'OTEL_RESOURCE_ATTRIBUTES'
/** Request id header, when `requestId` is enabled. */
export const REQUEST_ID_HEADER = 'x-request-id'
/** Bytes of log lines Node holds for a reader of its output that is slow; past this, lines are lost (and counted). */
export const LOG_BUFFER_BYTES = 16 * 1024 * 1024
/** Query parameters whose values access logs never write (any case); `logs.redact` adds to them. */
export const LOG_REDACT = [
  'token',
  'access_token',
  'refresh_token',
  'id_token',
  'code',
  'password',
  'secret',
  'key',
  'api_key',
  'apikey',
  'signature',
  'sig',
  'auth',
]
/** What a redacted value is written as. */
export const LOG_REDACTED = '[redacted]'
/** How many errors one entry of the log names: the one that was thrown, and those behind it (`cause`, `errors`). */
export const LOG_ERRORS = 10
/** `server.compression`: off unless the app turns it on (`true` or settings). */
export const COMPRESSION = false
/** Responses under this many bytes are sent uncompressed. */
export const COMPRESS_MIN_BYTES = 512
export const COMPRESS_ENCODINGS = ['br', 'gzip'] as const
/** Brotli quality for dynamic responses / for hashed assets (compressed once, then cached). */
export const BROTLI_QUALITY = 5
export const BROTLI_QUALITY_STATIC = 11
/** Gzip level for dynamic responses / for hashed assets. */
export const GZIP_LEVEL = 6
export const GZIP_LEVEL_STATIC = 9
/** Compressed files kept in memory (the Rust server keeps as many pages, apart from them). */
export const COMPRESS_CACHE_ENTRIES = 1000
/** Their memory in all: this many bytes for each of `COMPRESS_CACHE_ENTRIES`, or of `cacheEntries` when it is more. */
export const COMPRESS_CACHE_ENTRY_BYTES = 65_536
/** A file over this many bytes is compressed as it is sent, and no copy of it is kept. */
export const COMPRESS_COPY_BYTES = 32 * 1024 * 1024
/** Milliseconds a request waits for a file's first copy. After them it gets the file at the dynamic quality. */
export const COMPRESS_COPY_WAIT = 1000
/**
 * TypeScript: best copies made at once, and as many quick ones. Node has four threads for zlib, file reads and DNS
 * (Rust: half of the cores).
 */
export const COMPRESS_COPY_RUNS = 2
/** Bytes of a file that one piece of work compresses. A server that stops waits for the piece it has begun. */
export const COMPRESS_COPY_PIECE = 256 * 1024
/** Rust: a page or answer over this many bytes is compressed off the threads that serve requests, as files are. */
export const COMPRESS_INLINE_BYTES = 16_384
/** Media types worth compressing. */
export const COMPRESSIBLE =
  '^(text/|application/(javascript|json|xml|rss\\+xml|atom\\+xml|manifest\\+json|problem\\+json|ld\\+json|wasm)|image/svg\\+xml)'
export const INDEX_FILE = 'index.html'

// Build
/** CSS at or under this many bytes is inlined into `<head>`. */
export const INLINE_CSS_LIMIT = 14_000
/** CSS assets (fonts, images) under this many bytes stay inline as data URLs. */
export const CSS_ASSET_INLINE_LIMIT = 2048
/** Latin font files preloaded from CSS. */
export const FONT_PRELOADS = 3
/** `css.split`: one app sheet (`false`), one per route plus shared (`true`), or reusable layout sheets. */
export const CSS_SPLIT = false
/**
 * `css.shared`: with `css.split`, a CSS file used by more than this fraction of the routes goes into the shared sheet
 * (cached once) rather than into each route's. `1`: only `app.css` and the root layout's and boundaries' CSS are
 * shared; `0`: every file is.
 */
export const CSS_SHARED = 0.5
/** In layout mode even a popular layout stays with its routes unless the app sets `css.shared`. */
export const CSS_LAYOUT_SHARED = 1
/** `css.warnConflicts`: with `css.split`, warn when two files style the same selector in another order than before. */
export const CSS_WARN_CONFLICTS = true
/**
 * `css.transpile`: CSS is served as written (Baseline Widely available browsers read it), not lowered by Bun's
 * bundler for Chrome 80 and Safari 14.
 */
export const CSS_TRANSPILE = false
/** `css.minify`: production stylesheets lose comments and spare whitespace (the dev server never minifies). */
export const CSS_MINIFY = true
/** Emit no local font overrides until the app supplies measured metrics. */
export const CSS_FONT_FALLBACKS = false
/** Brotli KB budget for all island JS together (every page and shared chunk). */
export const BUDGET_CLIENT_JS = 30
/** Production builds write no source maps unless `sourcemap` asks. */
export const SOURCEMAP = false
/** `sourcemap: 'hidden'`: where the maps go, in `dist`, out of what is served. */
export const SOURCEMAP_DIR = 'sourcemaps'
/** Production builds write no SBOM unless `sbom` (or `fyrqo build --sbom`) asks. */
export const SBOM = false
/** Where the app's SBOM goes, in `dist`, out of what is served. */
export const SBOM_FILE = 'sbom.cdx.json'
/** Brotli KB budget for CSS. */
export const BUDGET_CSS = 20

// Static assets and caching
export const CACHE_IMMUTABLE = 'public, max-age=31536000, immutable'
export const CACHE_REVALIDATE = 'public, max-age=0, must-revalidate'
export const CACHE_PAGE = 'no-cache'
/** Static files get no `ETag` unless asked (`server.static.etag: true`: one from their size and date). */
export const STATIC_ETAG = false
/** Static files get `Last-Modified` (`server.static.lastModified`). */
export const STATIC_LAST_MODIFIED = true
/** Serve `/about` from `about.html`. */
export const STATIC_HTML_EXTENSION = true
/** Answer `Range` requests with 206 (and 416 for a range past the end). */
export const STATIC_RANGES = true
/** Serve files whose path has a part starting with `.`. */
export const STATIC_DOTFILES = false

// Documents
export const LANG = 'en'
export const SPECULATION_EAGERNESS = 'moderate' as const
/** `Clear-Site-Data` of the answer to a change: the pages the browser made ahead go, and nothing else. */
export const CLEAR_PAGES_AHEAD = '"prefetchCache", "prerenderCache"'
export const VIEW_TRANSITIONS = true
/** `content` of the `<meta name="viewport">` of every page (`app.viewport`; `false` leaves the tag out). */
export const VIEWPORT = 'width=device-width, initial-scale=1'
/**
 * The most bytes a before-paint script (`app.beforePaint`) may have once minified: these block rendering. Reading a
 * store's saved copy (`store()`) alone is about 2 KB, the deserializer of typed data (under 1 KB compressed).
 */
export const BEFORE_PAINT_MAX_BYTES = 4096
/** `app.etag: true`: pages and `json()` responses get a weak `ETag`, and a 304 when it matches. Off unless set. */
export const ETAG = false
/** Form posts from other sites are refused with 403 (`app.csrf`; `false` lets them through). */
export const CSRF = true
/** `/about/` gets a 308 to `/about` (`app.trailingSlash`: `'always'` adds the slash, `'ignore'` serves both). */
export const TRAILING_SLASH = 'never' as const

// Rendering
/** Milliseconds a page may wait for its data before 504 / keeping a streamed fallback. */
export const RENDER_TIMEOUT = 10_000
/** How many values of a loader's data are searched for promises that it returned without `defer`, outer ones first. */
export const LOADER_PROMISE_VALUES = 1000
/** `session.cookie`: the session cookie's name (`__Host-`: Secure, Path=/, no Domain; dropped in `fyrqo dev`). */
export const SESSION_COOKIE = '__Host-fyrqo-session'
/** `session.maxAge`: seconds a session lasts from when it starts (absolute timeout). */
export const SESSION_MAX_AGE = 86_400
/** `session.idle`: seconds without a request after which a session ends (idle timeout). */
export const SESSION_IDLE = 1_800
/** `session.secretEnv`: the environment variable (or platform binding) holding the session keys. */
export const SESSION_SECRET_ENV = 'SESSION_SECRET'
/** `app.session.store`: the data in the encrypted cookie, nothing to set up. */
export const SESSION_STORE = 'cookie'
/** `app.session.store: 'kv'`: the `ctx.kv` key of a session's data is this and its id. */
export const SESSION_KV_PREFIX = 'fyrqo:session:'
/** Bytes of name and value a browser takes in one cookie (RFC 6265bis); it drops a larger one and keeps the last. */
export const COOKIE_MAX_BYTES = 4096
/** Bytes from which `fyrqo dev` says that the session's cookie is getting full. */
export const SESSION_COOKIE_FULL = 3000
/** `rateLimit` rules count per client address unless they say otherwise. */
export const RATE_LIMIT_KEY = 'ip'
/** Bits of an IPv6 address that are one client: a home or a server usually has a whole /64 (RFC 6177). */
export const RATE_LIMIT_IPV6_PREFIX = 64
/** `app.cdn`: each host's purge API (`{zone}`: the zone id), tag header and credential variables (`env`). */
export const CDN_PURGE_CLOUDFLARE = 'https://api.cloudflare.com/client/v4/zones/{zone}/purge_cache'
export const CDN_PURGE_VERCEL = 'https://api.vercel.com/v1/edge-cache/invalidate-by-tags'
export const CDN_PURGE_NETLIFY = 'https://api.netlify.com/api/v1/purge'
export const CDN_CLOUDFLARE_TAG_HEADER = 'Cache-Tag'
export const CDN_VERCEL_TAG_HEADER = 'Vercel-Cache-Tag'
export const CDN_NETLIFY_TAG_HEADER = 'Netlify-Cache-Tag'
export const CDN_CLOUDFLARE_TOKEN_ENV = 'CLOUDFLARE_API_TOKEN'
export const CDN_CLOUDFLARE_ZONE_ENV = 'CLOUDFLARE_ZONE_ID'
export const CDN_VERCEL_TOKEN_ENV = 'VERCEL_TOKEN'
export const CDN_VERCEL_PROJECT_ENV = 'VERCEL_PROJECT_ID'
export const CDN_VERCEL_TEAM_ENV = 'VERCEL_TEAM_ID'
export const CDN_NETLIFY_TOKEN_ENV = 'NETLIFY_PURGE_API_TOKEN'
export const CDN_NETLIFY_SITE_ENV = 'NETLIFY_SITE_ID'
/** Seconds the first answer to an `Idempotency-Key` is kept for repeats (`export const idempotent`). */
export const IDEMPOTENCY_TTL = 86_400
/** Bound an interrupted write's pending marker independently of completed response retention. */
export const IDEMPOTENCY_PENDING_TTL = 300
/** Seconds (`Retry-After`) after which to repeat a request whose `Idempotency-Key` is in use by one that still runs. */
export const IDEMPOTENCY_RETRY_AFTER = 1
/** What each `ctx.kv` key of an `Idempotency-Key` begins with. */
export const IDEMPOTENCY_KV_PREFIX = 'fyrqo:idem'
/**
 * What `ctx.kv` in memory keeps for `Idempotency-Key`s at most, per process: entries, two for each request, and the
 * bytes of their keys and values. Past either, the oldest are dropped first.
 */
export const IDEMPOTENCY_MAX_ENTRIES = 50_000
export const IDEMPOTENCY_MAX_BYTES = 32_000_000
/** Seconds a `webhook-timestamp` may be from now, either way (`verifyWebhook(…, { tolerance })`): Standard Webhooks' 5 min. */
export const WEBHOOK_TOLERANCE = 300
/**
 * Deliveries `verifyWebhook` remembers in memory against replays, per process, when it is given no `store`; past it,
 * the oldest are forgotten first (RFC 0017).
 */
export const WEBHOOK_REPLAY_MAX_ENTRIES = 10_000
/** What `sign()` starts a webhook's id with, before 128 random bits in hex (`sign(…, { id })` sets one). */
export const WEBHOOK_ID_PREFIX = 'msg_'
export const REDIRECT_STATUS = 303

// Islands
/** Strategy for defining the first matching custom element on a page. */
export const ELEMENT_WHEN = 'visible'
/** How far outside the viewport a `client:visible` island starts loading (IntersectionObserver `rootMargin`). */
export const ISLAND_VISIBLE_MARGIN = '200px'
/** Most ms an island waits for an idle moment: `requestIdleCallback` may not run on a busy page or a hidden tab. */
export const ISLAND_IDLE_TIMEOUT = 2000
/** Milliseconds before an idle island hydrates in browsers without `requestIdleCallback`. */
export const ISLAND_IDLE_FALLBACK = 200
/** `client:load` islands get a `modulepreload` in `<head>` (`app.islands.preload`). */
export const ISLAND_PRELOAD = true
/** Extra uncompressed bytes of static dependencies to preload across load-time entries. */
export const ISLAND_SHARED_PRELOAD_BYTES = 0
/** Include the optional state attribute and events in the generated island loader. */
export const ISLAND_LIFECYCLE = false

// The response cache (`export const revalidate`)
/** Responses the in-memory cache keeps (`app.cache.maxEntries`); also bounds the tags and `every` timers. */
export const CACHE_MAX_ENTRIES = 500
/** Hosts `revalidatePath` remembers for cache stores without `keys()`; the oldest is forgotten first. */
export const CACHE_MAX_HOSTS = 256
/** Milliseconds a page waits for a copy from the cache's store; past it, the page is rendered. */
export const CACHE_READ_TIMEOUT = 1000
/** Milliseconds the cache's store gets to take a copy, behind the answer. */
export const CACHE_WRITE_TIMEOUT = 10_000
/** Milliseconds between two writes of one key: Workers KV takes one write per second to a key. */
export const CACHE_WRITE_INTERVAL = 1000
/** Milliseconds after an answer that could not be shared (`private`, a cookie) until the page is tried for a copy again. */
export const CACHE_UNSHARED_TIME = 5000
/** Times a session or the note of an `Idempotency-Key` is written before Workers KV's refusal counts as a failure. */
export const KV_WRITE_TRIES = 3
/** Milliseconds a request waits at most for a page that another one renders for both; past it, it renders the page. */
export const SHARED_RUN_TIMEOUT = 30_000
/** Milliseconds without a sign of life after which others begin anew what a Rust Worker's request did for them too. */
export const SHARED_RUN_SILENCE = 3000
/** Milliseconds a request keeps the other writes of the same session waiting at most. */
export const WRITE_TURN_TIMEOUT = 5000
/** Most seconds a copy stays in a store that expires, so those of earlier builds leave it: 30 days. */
export const CACHE_TTL_MAX = 2_592_000
/** `Cache-Control` of a cached route behind a guard or a `before` hook: caches in front would not ask either. */
export const CACHE_GUARDED = 'private, no-cache'
/**
 * Seconds past `after` a stale copy may be served while a fresh one renders (CDN `stale-while-revalidate`), for
 * routes that don't set `stale` (`app.revalidate.stale`; `false` never serves one).
 */
export const REVALIDATE_STALE = 86_400

// Security headers (`security` in fyrqo.config.ts): none is sent unless asked for, or `preset: 'strict'` sets it.
export const CONTENT_TYPE_OPTIONS = 'nosniff'
export const REFERRER_POLICY = 'strict-origin-when-cross-origin'
export const FRAME_OPTIONS = 'SAMEORIGIN'
export const CROSS_ORIGIN_OPENER_POLICY = 'same-origin'
/** `security.crossOriginResourcePolicy: true`. */
export const CROSS_ORIGIN_RESOURCE_POLICY = 'same-origin'
/** `security.preset: 'strict'`: directives it adds to the policy, over the defaults. */
export const STRICT_CSP_DIRECTIVES = [
  "base-uri 'none'",
  "require-trusted-types-for 'script'",
  'trusted-types fyrqo',
]
/** `Strict-Transport-Security` max-age in seconds: two years, what the preload list asks for. */
export const HSTS_MAX_AGE = 63_072_000
export const HSTS_INCLUDE_SUBDOMAINS = true
export const HSTS_PRELOAD = false
/**
 * `Permissions-Policy`: the powerful features a page does not get unless it asks. Only features browsers know: an
 * unknown one (`browsing-topics`, removed with the Topics API) logs a console warning in every document and frame.
 */
export const PERMISSIONS_POLICY = [
  'camera=()',
  'microphone=()',
  'geolocation=()',
  'payment=()',
  'usb=()',
]
/** `csp: true`: a strict policy. The build adds the hashes of the inline scripts Fyrqo writes to `script-src`. */
export const CSP_DIRECTIVES = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
]

/**
 * `security.cspNonce`: the source the policy holds in place of each request's nonce. Not a valid nonce (`{`), so a
 * host that serves the policy without replacing it (a static `_headers` file) only drops that source.
 */
export const CSP_NONCE_SOURCE = "'nonce-{fyrqo}'"
/** `security.reportMaxEntries`: differences one process remembers, each reported once (RFC 0017 bounds). */
export const SECURITY_REPORT_MAX_ENTRIES = 1000

// CORS (off unless `backend.cors` is set)
export const CORS_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] as const
/** Seconds browsers may cache a preflight answer. */
export const CORS_MAX_AGE = 600

// Stores
export const STORE_VERSION = 1
export const STORE_DEBOUNCE = 0
/** How long a `resource` result counts as fresh: no refetch on use, focus or reconnect until then (ms). */
export const RESOURCE_STALE_TIME = 0
/** How long a shared `resource` entry nothing uses is kept before it is freed (ms). */
export const RESOURCE_GC_TIME = 300_000
/** The most shared `resource` entries a page keeps that nothing uses; past it the least recently used goes. */
export const RESOURCE_MAX_ENTRIES = 100
/** How many times a failed `resource` fetch is tried again. */
export const RESOURCE_RETRY = 0
/** The wait before the first retry (ms); it doubles for each one after, up to `RESOURCE_RETRY_MAX_DELAY`. */
export const RESOURCE_RETRY_DELAY = 250
export const RESOURCE_RETRY_MAX_DELAY = 30_000
/** What `guard: 'dirty'` asks before a client navigation leaves unsaved changes (browsers word their own on unload). */
export const STORE_GUARD_MESSAGE = 'Leave this page? Changes you made will not be saved.'
/** The most undo steps `history()` keeps. */
export const STORE_HISTORY_LIMIT = 50
/** Changes this close together (ms) are one undo step: typing a word is one step, not one per letter. */
export const STORE_HISTORY_GROUP_MS = 300

// Data (`ctx.kv`, `ctx.db`, `ctx.files`)
/** The `fs` file store's folder, relative to the project root. */
export const DATA_FILES_DIR = '.data/files'
/** The age (ms) from which a temporary file in that folder is a crash's leftover, not a write that still runs. */
export const DATA_FILES_TEMP_AGE = 3_600_000

// Languages: TypeScript and Rust only
/** The app's tsconfig, relative to the project root. */
export const TSCONFIG = 'tsconfig.json'
/** Source extensions that are refused (plain JavaScript). */
export const JS_EXTENSIONS = ['.js', '.jsx', '.mjs', '.cjs'] as const
/** Compiler options a Fyrqo app's tsconfig must enable. */
export const STRICT_OPTIONS = ['strict', 'exactOptionalPropertyTypes'] as const
/** Opt into Rust translation checks on the TypeScript runtime. */
export const PORTABLE = false

// OpenAPI and the API reference page (both off unless enabled)
export const OPENAPI_ENABLED = false
/** Serve the document over HTTP (when enabled); `false` only writes it at build time. */
export const OPENAPI_SERVE = true
export const OPENAPI_PATH = '/openapi.json'
export const CLIENTS_DIR = 'clients'
export const API_DOCS_ENABLED = false
export const API_DOCS_PATH = '/docs/api'
export const API_DOCS_TRY_IT = true
/** Where `api.docs.staticExport` writes the page, relative to the output directory. */
export const API_DOCS_STATIC_OUT = 'api-docs/index.html'
/** How the API reference groups operations that name no group: by route folder, or by tag. */
export const API_DOCS_GROUPS = 'folders' as const
/** The API reference's code samples, in this order. */
export const API_DOCS_CODE_SAMPLES = ['curl', 'fetch', 'client'] as const
/** `api.validateResponses` in `fyrqo dev` and tests: endpoint answers are checked against their declared schemas. */
export const API_VALIDATE_RESPONSES_DEV = true
/** `api.validateResponses` in `preview` and production builds: off, so they carry none of the check. */
export const API_VALIDATE_RESPONSES = false
/** `api.securityCheck`: a route's `security` is documented, and checking it is the app's (`'enforce'`: a 401). */
export const API_SECURITY_CHECK = 'document' as const
export const API_VERSION_PATH = '/v{version}' // `api.version.path`, below `api.base`: `Api-Version: 2` → `/v2/…`

// The typed client (`fyrqo/client`): `backoff()`, the retry policy
/** How many times `backoff()` tries a failed call again. */
export const CLIENT_RETRY_LIMIT = 2
/**
 * The ceiling of `backoff()`'s first wait (ms); it doubles for each retry after, up to `CLIENT_RETRY_MAX_DELAY`.
 * Each wait is a random part of its ceiling (full jitter), so clients that failed together don't retry together.
 */
export const CLIENT_RETRY_DELAY = 300
export const CLIENT_RETRY_MAX_DELAY = 10_000
/** The longest `Retry-After` (ms) `backoff()` waits for: a server that asks for longer gets no retry. */
export const CLIENT_RETRY_AFTER_MAX = 60_000
/** Methods `backoff()` retries without an `Idempotency-Key`: the idempotent ones (RFC 9110 §9.2.2). */
export const CLIENT_RETRY_METHODS = ['GET', 'HEAD', 'OPTIONS', 'PUT', 'DELETE']
/** Statuses `backoff()` retries: timeouts, too early, too many requests, and the server errors a retry may get past. */
export const CLIENT_RETRY_STATUSES = [408, 425, 429, 500, 502, 503, 504]

// Request validation: the rules both runtimes check values with, written once. Each runs in linear time in a
// backtracking engine (JavaScript's) as well as in Rust's regex-lite, and spells out JavaScript's `\s`, which
// regex-lite reads as ASCII whitespace only. Plain literals, not `String.raw`: a tagged template is a call, which
// a bundler keeps in every bundle that imports this module.
const SPACE =
  '\\t\\n\\v\\f\\r \\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff'
/** `format: 'email'`: one `@`, and a dot in the domain that is neither its first nor its last character. */
export const SCHEMA_FORMAT_EMAIL = `^[^${SPACE}@]+@[^${SPACE}@][^${SPACE}@.]*\\.[^${SPACE}@]+$`
export const SCHEMA_FORMAT_UUID =
  '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
export const SCHEMA_FORMAT_URI = `^[a-zA-Z][a-zA-Z0-9+.-]*:[^${SPACE}]*$`
export const SCHEMA_FORMAT_DATE = '^\\d{4}-\\d{2}-\\d{2}$'
export const SCHEMA_FORMAT_DATE_TIME =
  '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d+)?(Z|[+-]\\d{2}:\\d{2})$'
/** A number in a query string or a path param: decimal only. */
export const SCHEMA_NUMERIC = '^-?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?$'
/** Compiled `pattern`s each runtime keeps for reuse; one past it compiles on each use. */
export const SCHEMA_PATTERN_CACHE = 256
/** Bound request validation work and diagnostic responses in both runtimes. */
export const SCHEMA_MAX_ISSUES = 100
export const SCHEMA_MAX_DEPTH = 64
/** How long (ms) a write to a SQLite file waits for another writer, in this process or another one. */
export const SQLITE_BUSY_TIMEOUT = 5000
/** The longest pause (ms) between two tries while another process writes to a SQLite file. */
export const SQLITE_BUSY_PAUSE = 25
/** Write interval for bounded expiry collection in SQLite KV. */
export const SQLITE_KV_SWEEP_WRITES = 64
/** How far back (minutes) a call of the host's scheduler looks for a missed run, where all instances share the locks. */
export const JOBS_CRON_CATCHUP = 60

// Realtime channels (`src/channels/<name>.ts`, served at `/_fyrqo/ch/<name>`)
export const CHANNEL_PREFIX = '/_fyrqo/ch/'
/** Milliseconds between SSE keep-alive comments. */
export const REALTIME_HEARTBEAT = 25_000
/** Largest accepted channel message, in bytes. */
export const REALTIME_MAX_MESSAGE_BYTES = 65_536
/**
 * Bytes one realtime connection may have waiting, each way: frames its client has not read, and messages a handler has
 * not got to. Above it the connection is closed (the client reconnects).
 */
export const REALTIME_MAX_QUEUED_BYTES = 1_048_576
/** Milliseconds a WebSocket may take to open before a client that can falls back to SSE. */
export const REALTIME_HANDSHAKE_TIMEOUT = 5_000
/** Milliseconds the end of a channel connection waits for the other side to take the next of the last messages. */
export const REALTIME_CLOSE_TIMEOUT = 5_000
/** What a received message takes of `realtime.maxQueuedBytes` besides its text, while it waits for its handler. */
export const REALTIME_MESSAGE_COST = 64
export const REALTIME_TRANSPORTS = ['websocket', 'sse'] as const
/**
 * The header an SSE client's POSTs carry its session's token in (from its `hello` frame): only the
 * client that opened the stream can send frames into it.
 */
export const CHANNEL_TOKEN_HEADER = 'x-fyrqo-channel-token'
/** The header that carries a channel connection's `locals` to the Durable Object that serves it (Cloudflare). */
export const CHANNEL_LOCALS_HEADER = 'x-fyrqo-channel-locals'
/** Random bytes in an SSE session's POST token (hex on the wire). */
export const CHANNEL_TOKEN_BYTES = 32

// Pub/sub between server instances (`drivers.pubsub`): the topics of `sync` stores (`<prefix><id>`) and channels
export const PUBSUB_STORE_TOPIC = 'fyrqo:store:'
export const PUBSUB_CHANNEL_TOPIC = 'fyrqo:ch:'

// Reader preferences (`preference()` from fyrqo/store; RFC 0007 §7a)
/** The one cookie every declared preference is kept in, readable on the server. */
export const PREFERENCES_COOKIE = 'fyrqo-prefs'
/** Seconds the preferences cookie is kept: one year. */
export const PREFERENCES_MAX_AGE = 31_536_000
/**
 * `localStorage` key the preferences are mirrored to, for static hosting. Not a `fyrqo:<id>` name: those are the
 * keys persisted stores save under, and a store with this one would overwrite the preferences.
 */
export const PREFERENCES_STORAGE_KEY = 'fyrqo-prefs'
/** Milliseconds a prerendered page stays hidden at most while the head script swaps it for the chosen locale's file. */
export const PREFERENCES_GUARD_TIMEOUT = 300

// Server and browser code (RFC 0015)
/** Environment variables whose name starts with this are public: browser code may read them, inlined at build time. */
export const ENV_PUBLIC_PREFIX = 'FYRQO_PUBLIC_'
/** Search the browser build for the values of server variables, and fail the build on a match. */
export const ENV_SCAN = true
/** Server variables with a value shorter than this are not searched for: a short value is found by chance. */
export const ENV_SCAN_MIN_LENGTH = 8
/** The folder under `srcDir` whose modules are server-only: the browser build fails if island code reaches one. */
export const SERVER_ONLY_DIR = 'server'
/** An island whose props serialize to more than this many bytes gets a warning in dev: they are in the page's HTML. */
export const ISLAND_PROPS_WARN_BYTES = 16 * 1024

// Headers between Fyrqo's own parts. Not options: both ends ship together.
/** On a request the build (or the response cache) renders a page with: the page renders as it would be served, uncached. */
export const PRERENDER_HEADER = 'x-fyrqo-prerender'
/** On a cached route's response: `HIT`, `STALE` or `MISS`, which the metrics count. */
export const CACHE_STATE_HEADER = 'x-fyrqo-cache'
/** What `CACHE_STATE_HEADER` says: served from the cache, served stale while refreshed behind, or rendered now. */
export const ISR_STATES = ['HIT', 'STALE', 'MISS'] as const
/**
 * On a response to a Fyrqo server that asks for it: the matched route's pattern (`/blog/[slug]`), for the metrics,
 * spans and logs. The server removes it: the routes' structure is not the client's business.
 */
export const ROUTE_HEADER = 'x-fyrqo-route'
/** On a response to a Fyrqo server that asks for it: the request's phases, as `Server-Timing` entries. The server removes it. */
export const TIMING_HEADER = 'x-fyrqo-timing'
/** The `Server-Timing` entries of a request (RFC 0029), in the order both runtimes write them; `total` is last. */
export const SERVER_TIMING_PHASES = [
  'hooks',
  'guard',
  'load',
  'render',
  'handler',
  'total',
] as const
/** Set and removed again to learn whether a response's headers can still change (CORS on an immutable answer). */
export const CORS_PROBE_HEADER = 'x-fyrqo-probe'
/** `Cache-Control` of the documents the build hands both runtimes (the OpenAPI document, the API reference). */
export const CACHE_BUILTIN = 'no-cache'
/** The paths `fyrqo dev` keeps for the platform's own dev endpoints (Cloudflare: a cron run). */
export const DEV_PATH_PREFIX = '/_fyrqo/dev/'
/** The name `#[fyrqo::export]` gives a function's JSON wrapper: `<prefix><name>`, which the build calls. */
export const EXPORT_WRAPPER_PREFIX = '__fyrqo_export_'

/** `app.navigation`: normal page loads (no JavaScript for navigation). */
export const NAVIGATION = 'document' as const
/** Where `ctx.kv` keeps values, and where the response cache keeps responses: in memory, per instance. */
export const KV_DRIVER = 'memory' as const
export const CACHE_STORE_DRIVER = 'memory' as const
/** The SQLite file of the `sqlite` drivers: an in-memory database, gone at exit. */
export const SQLITE_PATH = ':memory:'
/** `app.deferMaxTasks`: `ctx.defer` tasks running at once per instance; past it, a response waits for its own (back-pressure, RFC 0017). */
export const BACKGROUND_MAX_TASKS = 1024
/** `fyrqo/test`'s `loadApp` with `runtime: 'rust'`: milliseconds the built server may take to listen. */
export const TEST_START_TIMEOUT = 30_000
/** Where a `fyrqo/test` Rust build (`test` feature) answers the test kit (jobs, clock), and its key's variable. */
export const TEST_HOOKS_PATH = '/_fyrqo/test'
export const TEST_KEY_ENV = 'FYRQO_TEST_KEY'

// Jobs and schedules (`src/jobs/*.ts`, RFC 0023)
/** Background jobs, one module each, a folder in `srcDir` (`jobs.dir`). */
export const JOBS_DIR = 'jobs'
/** `jobs.driver`: where queued jobs wait. In memory, per process: lost on restart, and the server says so. */
export const JOBS_DRIVER = 'memory' as const
/** Times a job runs at most, the first run included (`retry.attempts`). */
export const JOB_ATTEMPTS = 3
/** How the wait between two runs of a failing job grows (`retry.backoff`): `exponential`, `linear` or `fixed`. */
export const JOB_BACKOFF = 'exponential' as const
/** Milliseconds before the first retry (`retry.minDelay`). */
export const JOB_MIN_DELAY = 10_000
/** The longest wait between two runs, in milliseconds (`retry.maxDelay`). */
export const JOB_MAX_DELAY = 3_600_000
/** Milliseconds one run may take before it counts as failed (`timeout`). */
export const JOB_TIMEOUT = 60_000
/** Runs of one job at once, per process (`concurrency`). */
export const JOB_CONCURRENCY = 1
/** Whether a schedule's tick queues a run while the last one waits or runs (`overlap`). */
export const JOB_OVERLAP = false
/** `jobs.poll`: milliseconds between two looks at a shared queue (the `database` driver) for due jobs. */
export const JOBS_POLL = 1000
/** `jobs.maxQueued`: jobs the memory driver holds; past it, `ctx.jobs.send()` throws (RFC 0017). */
export const JOBS_MAX_QUEUED = 10_000
/** `jobs.maxFailed`: dead letters the memory driver keeps, newest first. */
export const JOBS_MAX_FAILED = 1000
/** `jobs.maxPayloadBytes`: the largest payload, as JSON (a Cloudflare Queues message holds 128 KB). */
export const JOBS_MAX_PAYLOAD_BYTES = 65_536
/** Dead letters `ctx.jobs.failed()` lists when asked for no number. */
export const JOBS_FAILED_LIST = 100
/** Milliseconds a claimed job is held past its `timeout`: a worker that died lets it go after that. */
export const JOBS_LEASE_MARGIN = 30_000
/**
 * Milliseconds the queue has to answer a question. Less than the lease's margin: a claimed job must start while its
 * lease still covers its `timeout`.
 */
export const JOBS_QUEUE_TIMEOUT = 10_000
/** Milliseconds the runner waits for one answer of the queue before it asks the next question beside it. */
export const JOBS_QUEUE_PATIENCE = 100
/**
 * Milliseconds before the queue is asked again to note what a run did, when it failed: four times as long each time,
 * while the job is held.
 */
export const JOBS_NOTE_PAUSE = 100
/** Milliseconds between two looks for queued jobs that the build does not have (renamed or removed since). */
export const JOBS_UNKNOWN_EVERY = 3_600_000
/**
 * Milliseconds after its time that a job of an unknown name becomes a dead letter (a week): long enough for a
 * deployment that is taken back, and nobody has to find the row by hand.
 */
export const JOBS_UNKNOWN_KEPT = 604_800_000
/** The `key` of a schedule's run: one waits or runs at a time, unless the job says `overlap`. */
export const JOBS_SCHEDULE_KEY = '@schedule'
/** The `database` driver's tables: the jobs (queued, running and dead letters) and the schedule locks. */
export const JOBS_TABLE = 'fyrqo_jobs'
export const JOBS_LOCK_TABLE = 'fyrqo_job_locks'
/**
 * Milliseconds a schedule's lock on one tick is kept after the next tick: until then it says that this one was run, to
 * a slow instance and to a server that starts.
 */
export const JOBS_LOCK_TTL = 86_400_000
/** Milliseconds the queue remembers that it has seen a schedule (ten years): only one it knows can have missed a run. */
export const JOBS_SCHEDULE_TTL = 315_360_000_000
/** `jobs.binding`: the Workers binding of the Cloudflare Queues producer the `cloudflare-queues` driver sends to. */
export const JOBS_QUEUE_BINDING = 'FYRQO_JOBS_QUEUE'
/** `ctx.kv` keys that remember a `key`'s job on Cloudflare Queues (it has no lookup of its own). */
export const JOBS_KEY_PREFIX = 'fyrqo:job-key:'
/** Where jobs run in a built server (`--jobs`, `server.jobs`): `on` (with HTTP), `off` (HTTP only), `only` (no HTTP). */
export const JOBS_MODE = 'on' as const
/** Overrides `server.jobs` where the server runs, as `--jobs` does. */
export const ENV_JOBS = 'FYRQO_JOBS'
/** The path serverless hosts' crons (Vercel) call to run a schedule; the request must carry `CRON_SECRET`. */
export const JOBS_CRON_PATH = '/_fyrqo/jobs/cron'
/** The variable holding the secret a host's cron call carries as a bearer token (Vercel sets it). */
export const JOBS_CRON_SECRET_ENV = 'CRON_SECRET'
/** Years of a time zone's offsets the build writes for the Rust runtime (it has no time zone database). */
export const JOBS_ZONE_YEARS = 30
