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
/** Cloudflare's limit on `run_worker_first` patterns and `_routes.json` rules. */
export const CLOUDFLARE_ROUTE_RULES_MAX = 100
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

// Servers
/** Dev server port: "FYRQ" on a phone keypad. Preview uses the next one. */
export const DEV_PORT = 3977
/** How many ports dev/preview try when the port is taken. */
export const PORT_ATTEMPTS = 20
/** Production server port when neither the option nor `$PORT` is set. */
export const SERVER_PORT = 3000
export const SERVER_HOST = '0.0.0.0'

// Fyrqo Server (@fyrqo/serve and the Rust fyrqo-server)
/** Largest request body accepted, in bytes (413 above it). */
export const BODY_LIMIT = 10 * 1024 * 1024
/** Milliseconds a client may take to send the request headers (slowloris protection). */
export const HEADERS_TIMEOUT = 30_000
/** Milliseconds a client may take to send the whole request. */
export const REQUEST_TIMEOUT = 60_000
/** Seconds an idle keep-alive connection stays open. */
export const KEEP_ALIVE_TIMEOUT = 5
/** How many run requests in parallel (RFC 0026): `'auto'` is every core the process may use. */
export const SERVER_WORKERS = 'auto' as const
/** The part of the machine's CPU the server leaves free: above `1 - reserve`, new requests wait. */
export const SERVER_RESERVE = 0.1
/** Requests that may wait while the server is at its limit; past it, 503 with `Retry-After`. */
export const SERVER_QUEUE = 1024
/** Overrides `server.workers` where the server runs, as `PORT` does the port. */
export const ENV_WORKERS = 'FYRQO_WORKERS'
/** Milliseconds between two measurements of the CPU the server uses, for the reserve. */
export const CAPACITY_INTERVAL = 1000
/** `Retry-After` seconds of the 503 a full queue answers. */
export const CAPACITY_RETRY_AFTER = 1
/** Milliseconds before a TypeScript worker process that died is started again. */
export const WORKER_RESTART_DELAY = 1000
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
/** `server.tls.http3`: HTTP/3 next to HTTP/1.1 and HTTP/2 where the server has it. */
export const TLS_HTTP3 = true
/** `server.tls.reload`: seconds between checks for a renewed certificate (`0`: never). */
export const TLS_RELOAD = 60
/** How long `Alt-Svc` tells browsers HTTP/3 stays available, in seconds. */
export const ALT_SVC_MAX_AGE = 86_400
export const SHUTDOWN_SIGNALS = ['SIGTERM', 'SIGINT'] as const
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
/** The longest CPU profile one request may ask for, in seconds (`?cpu=<seconds>`; RFC 0017 bounds). */
export const PROFILE_CPU_MAX_SECONDS = 60
/** Microseconds between two samples of a CPU profile: V8's own default, and 1 kHz for the Rust profiler. */
export const PROFILE_CPU_SAMPLE_US = 1000
/** Where spans and metrics go when `telemetry` is on and no endpoint is set: a collector on this machine (OTLP/HTTP). */
export const OTLP_ENDPOINT = 'http://localhost:4318'
/** Milliseconds between sends of spans and metrics to the collector. */
export const OTLP_INTERVAL = 5_000
/** Spans per request to the collector. */
export const OTLP_BATCH = 512
/** Spans held while the collector is slow or away; the oldest go first past this. */
export const OTLP_QUEUE = 2_048
/** `service.name` when neither `telemetry.serviceName` nor `OTEL_SERVICE_NAME` is set. */
export const TELEMETRY_SERVICE_NAME = 'fyrqo-app'
/** Share of new traces recorded (a trace continued from `traceparent` keeps its caller's choice). */
export const TELEMETRY_SAMPLE = 1
/** The OpenTelemetry environment variables `telemetry` reads, as every OpenTelemetry SDK does. */
export const OTEL_ENDPOINT_ENV = 'OTEL_EXPORTER_OTLP_ENDPOINT'
export const OTEL_SERVICE_NAME_ENV = 'OTEL_SERVICE_NAME'
export const OTEL_HEADERS_ENV = 'OTEL_EXPORTER_OTLP_HEADERS'
/** Request id header, when `requestId` is enabled. */
export const REQUEST_ID_HEADER = 'x-request-id'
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
/** Responses under this many bytes are sent uncompressed. */
export const COMPRESS_MIN_BYTES = 512
export const COMPRESS_ENCODINGS = ['br', 'gzip'] as const
/** Brotli quality for dynamic responses / for hashed assets (compressed once, then cached). */
export const BROTLI_QUALITY = 5
export const BROTLI_QUALITY_STATIC = 11
/** Gzip level for dynamic responses / for hashed assets. */
export const GZIP_LEVEL = 6
export const GZIP_LEVEL_STATIC = 9
/** Hashed assets kept compressed in memory. */
export const COMPRESS_CACHE_ENTRIES = 1000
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
/** URL prefix of the files the build writes: island code, CSS, fonts, images and catalog chunks (`assetsPrefix`). */
export const ASSETS_PREFIX = '/_fyrqo/'
export const CACHE_IMMUTABLE = 'public, max-age=31536000, immutable'
export const CACHE_REVALIDATE = 'public, max-age=0, must-revalidate'
export const CACHE_PAGE = 'no-cache'
/** Static files get an `ETag` from their size and date (`server.static.etag`). */
export const STATIC_ETAG = true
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
export const VIEW_TRANSITIONS = true
/** `content` of the `<meta name="viewport">` of every page (`app.viewport`; `false` leaves the tag out). */
export const VIEWPORT = 'width=device-width, initial-scale=1'
/**
 * The most bytes a before-paint script (`app.beforePaint`) may have once minified: these block rendering. Reading a
 * store's saved copy (`store()`) alone is about 2 KB, the deserializer of typed data (under 1 KB compressed).
 */
export const BEFORE_PAINT_MAX_BYTES = 4096
/** Pages and `json()` responses get a weak `ETag`, and a 304 when it matches (`app.etag`). */
export const ETAG = true

// Rendering
/** Milliseconds a page may wait for its data before 504 / keeping a streamed fallback. */
export const RENDER_TIMEOUT = 10_000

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
/** `rateLimit` rules count per client address unless they say otherwise. */
export const RATE_LIMIT_KEY = 'ip'
/** Seconds the first answer to an `Idempotency-Key` is kept for repeats (`export const idempotent`). */
export const IDEMPOTENCY_TTL = 86_400
/**
 * Seconds a webhook's `webhook-timestamp` may be from now, either way (`verifyWebhook(…, { tolerance })`): the
 * Standard Webhooks reference libraries' five minutes.
 */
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
/** How far outside the viewport a `client:visible` island starts loading (IntersectionObserver `rootMargin`). */
export const ISLAND_VISIBLE_MARGIN = '200px'
/**
 * Milliseconds an island waiting for an idle moment waits at most: `requestIdleCallback` may not
 * run on a busy page or in a hidden tab, so a timer bounds it.
 */
export const ISLAND_IDLE_TIMEOUT = 2000
/** Milliseconds before an idle island hydrates in browsers without `requestIdleCallback`. */
export const ISLAND_IDLE_FALLBACK = 200
/** `client:load` islands get a `modulepreload` in `<head>` (`app.islands.preload`). */
export const ISLAND_PRELOAD = true

// The response cache (`export const revalidate`)
/** Responses the in-memory cache keeps (`app.cache.maxEntries`); also bounds the tags and `every` timers. */
export const CACHE_MAX_ENTRIES = 500
/** Hosts `revalidatePath` remembers for cache stores without `keys()`; the oldest is forgotten first. */
export const CACHE_MAX_HOSTS = 256
/**
 * Seconds past `after` a stale copy may be served while a fresh one renders (CDN `stale-while-revalidate`), for
 * routes that don't set `stale` (`app.revalidate.stale`; `false` never serves one).
 */
export const REVALIDATE_STALE = 86_400

// Client navigation
export const NAV_PREFETCH = 'hover' as const
export const NAV_VIEW_TRANSITION = true
/** Milliseconds before `<html data-nav>` is set, so quick navigations never flash a loader. */
export const NAV_SHOW_AFTER = 120
/** Milliseconds a prefetched page stays fresh. */
export const NAV_PREFETCH_TTL = 30_000
/** Prefetched pages the client router holds at once: past it, the oldest go first. */
export const NAV_PREFETCH_MAX_ENTRIES = 32
/** Bytes of prefetched HTML the client router holds at once (two a character, as the browser keeps text). */
export const NAV_PREFETCH_MAX_BYTES = 8_000_000
/** Milliseconds the client router waits for its own step out of an overlay's history entry before going on without it. */
export const NAV_STEP_TIMEOUT = 1000

// Security headers (`security` in fyrqo.config.ts). The first two are on by default; the others when asked for.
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

// Languages: TypeScript and Rust only
/** The app's tsconfig, relative to the project root. */
export const TSCONFIG = 'tsconfig.json'
/** Source extensions that are refused (plain JavaScript). */
export const JS_EXTENSIONS = ['.js', '.jsx', '.mjs', '.cjs'] as const
/** Compiler options a Fyrqo app's tsconfig must enable. */
export const STRICT_OPTIONS = ['strict', 'exactOptionalPropertyTypes'] as const
/** Server-side TS must stay translatable to Rust (checked live in dev). */
export const PORTABLE = true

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
/** How the API reference groups operations: by tag, or by path. */
export const API_DOCS_GROUPS = 'tags' as const
/** `api.validateResponses` in `fyrqo dev` and tests: endpoint answers are checked against their declared schemas. */
export const API_VALIDATE_RESPONSES_DEV = true
/** `api.validateResponses` in `preview` and production builds: off, so they carry none of the check. */
export const API_VALIDATE_RESPONSES = false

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

// Realtime channels (`src/channels/<name>.ts`, served at `/_fyrqo/ch/<name>`)
export const CHANNEL_PREFIX = '/_fyrqo/ch/'
/** Milliseconds between SSE keep-alive comments. */
export const REALTIME_HEARTBEAT = 25_000
/** Largest accepted channel message, in bytes. */
export const REALTIME_MAX_MESSAGE_BYTES = 65_536
/** Bytes of outgoing frames one realtime connection may have waiting: a client further behind is disconnected (it reconnects). */
export const REALTIME_MAX_QUEUED_BYTES = 1_048_576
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
/** How a string `src` gets a srcset: `'none'`, `'vercel'`, `'netlify'` or a URL template. */
export const IMAGE_LOADER = 'none'
/** Encoded images not used by a build for this many days are deleted from the cache. */
export const IMAGE_CACHE_MAX_AGE_DAYS = 30
/** Where encoded images are served: the `img/` folder of `assetsPrefix`, so they are immutable everywhere. */
export const IMAGE_PREFIX = `${ASSETS_PREFIX}img/`
/** Largest source accepted, in pixels (decompression bombs, and memory on small machines). */
export const IMAGE_MAX_PIXELS = 40_000_000

// Progressive web app (`pwa` in the config)
export const PWA_MANIFEST_PATH = '/manifest.webmanifest'
export const PWA_DISPLAY = 'standalone'
export const PWA_START_URL = '/'
export const PWA_SCOPE = '/'
/** Cache pages and build files in a service worker, so the app opens offline. */
export const PWA_OFFLINE = true
export const SERVICE_WORKER_PATH = '/sw.js'
/** Name prefix of the service worker's caches: older ones with it are deleted when a new build activates. */
export const SERVICE_WORKER_CACHE = 'fyrqo-'

// Link preview images (`og` in the config; RFC 0008)
/** Width and height of a preview image: the size Open Graph and X/Twitter large cards show without cropping. */
export const OG_WIDTH = 1200
export const OG_HEIGHT = 630
/** Folder of the generated images in the client output: `/og/docs/routing.png`. */
export const OG_DIR = 'og'
/** The card component, when the app has one; otherwise the built-in card is used. */
export const OG_TEMPLATE = 'src/og.tsx'

// Translation (`i18n` in the config, `fyrqo/i18n`; RFC 0007). Off unless `i18n` is set.
/** Where the locale lives in the URL: `prefix`, `prefix-except-source`, `domain`, `query` or `none`. */
export const I18N_ROUTING = 'prefix-except-source' as const
/** `query` routing: the parameter that names the locale (`?lang=es`). */
export const I18N_QUERY_PARAM = 'lang'
/** How a request whose URL names no locale is matched, in order. A URL that names one always wins. */
export const I18N_DETECT = ['url', 'cookie', 'header']
/** The cookie that keeps the reader's explicit choice (strictly functional: set only by `setLocale`). */
export const I18N_COOKIE = 'fyrqo-locale'
/** Seconds the locale cookie is kept: one year. */
export const I18N_COOKIE_MAX_AGE = 31_536_000
/** `'all'` ships machine translations (`ai` entries); `'approved'` only human and approved ones. */
export const I18N_SHIP = 'all' as const
/** An untranslated message: `'source'`, `'fallback'` (the fallback chain), `'key'` (dev: `[msgid]`) or `'error'`. */
export const I18N_MISSING = 'source' as const
/** A `fuzzy` entry (its source changed): shown as the source (`'source'`) or as it is (`'show'`). */
export const I18N_FUZZY = 'source' as const
/** The catalog folder, relative to the project root. */
export const I18N_DIR = 'src/locales'
/** Catalog format: gettext `po` or `json`. */
export const I18N_FORMAT = 'po' as const
/** Translated route segments (`/es/precios`). */
export const I18N_TRANSLATE_PATHS = false
/** `setLocale`: swap the page in place (`'swap'`) or load it fully (`'reload'`). */
export const I18N_SWITCH = 'swap' as const
/** A changed message keeps its old translation (as `fuzzy`) when the texts are at least this similar (Levenshtein ratio). */
export const I18N_FUZZY_MATCH = 0.6
/** Width `.po` lines are wrapped at, as gettext's own tools do. */
export const I18N_PO_WIDTH = 79
/** Where islands' per-locale catalog chunks are served: the `i18n/` folder of `assetsPrefix` (hashed, so immutable). */
export const I18N_CHUNK_PREFIX = `${ASSETS_PREFIX}i18n/`
/** Languages written right to left, for runtimes without `Intl.Locale#getTextInfo`. */
export const I18N_RTL = [
  'ar',
  'arc',
  'ckb',
  'dv',
  'fa',
  'ha-Arab',
  'he',
  'khw',
  'ks',
  'ps',
  'sd',
  'syr',
  'ug',
  'ur',
  'yi',
]
/** User agents never redirected by `Accept-Language` (lowercase substrings): crawlers index every locale from its URL. */
export const I18N_CRAWLERS = [
  'bot',
  'crawl',
  'spider',
  'slurp',
  'facebookexternalhit',
  'embedly',
  'lighthouse',
  'preview',
]
/**
 * Links to these paths, and to files (a last segment with an extension), keep their URL in every locale: Fyrqo's
 * own prefix (the realtime channels, the health check). Build files are files, so they need no entry wherever
 * `assetsPrefix` puts them. The app's API folders are found by the build (`I18nOptions.unlocalized`), never assumed.
 */
export const I18N_UNLOCALIZED = ['/_fyrqo']
/** Status of the redirect from `/` (or an unprefixed page with `prefix` routing) to the detected locale. */
export const I18N_REDIRECT_STATUS = 302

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
/** On the client router's and the locale switch's page fetches: an in-place navigation, not a document load. */
export const NAV_HEADER = 'x-fyrqo-nav'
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

/**
 * Deferred work (`ctx.defer`, `background()`) running at once, per server instance. Past it, a response waits for
 * its own deferred work before it is sent: back-pressure, not an unbounded queue (RFC 0017).
 */
export const BACKGROUND_MAX_TASKS = 1024

/** `fyrqo/test`'s `loadApp` with `runtime: 'rust'`: milliseconds the built server may take to listen. */
export const TEST_START_TIMEOUT = 30_000

/**
 * `loadApp(root, { runtime: 'rust' })`: where the Rust server it builds (with the `test` cargo feature, never in
 * `fyrqo build`) answers the test kit (the jobs sent and run, the clock), and the variable holding the key it asks for.
 */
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
/** The `database` driver's tables: the jobs (queued, running and dead letters) and the schedule locks. */
export const JOBS_TABLE = 'fyrqo_jobs'
export const JOBS_LOCK_TABLE = 'fyrqo_job_locks'
/** Milliseconds a schedule's lock on one tick is kept, so a slow instance can't take the same tick later. */
export const JOBS_LOCK_TTL = 86_400_000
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
