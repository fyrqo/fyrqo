/**
 * How an app changes each default that is not a config option (RFC 0020). Every export of
 * `packages/fyrqo/src/config/defaults.ts` is one of:
 *
 * - a config option: `schema.ts` reads it as `d.NAME`, and it needs no entry here;
 * - `option`: set where it is used, through an adapter's or a function's own option, or a file the app owns; or
 *   moved by a config option it is a part of (`IMAGE_PREFIX` is a folder of `assetsPrefix`);
 * - `fixed`: fixed by design, with the reason (a platform's rule, or a detail the browser and server must agree on);
 * - `planned`: should be changeable and is not yet. This list only gets shorter.
 *
 * `scripts/defaults.test.ts` fails on a default with none of these, and `docs/guide/config.md` lists the fixed
 * ones, so nothing is forced on an app without saying so.
 */
import { type DefaultClass, fixed, option } from './defaults-class.ts'
import { WORKERS } from './defaults-classes-workers.ts'

/** Two parts of one build speak so. */
const BETWEEN_US = 'The two ends of a socket come from one build, and nobody else speaks there.'

const ENV_NAME =
  'The name of an environment variable that overrides an option at deploy time. Deploy scripts need it to stay the same.'
const PLATFORM_ICONS = 'The sizes the platform asks for.'
const CHANNEL_PROTOCOL =
  "Part of the protocol between Fyrqo's realtime client and server, which ship together."

const PUBSUB_TOPICS =
  'What every instance of the app subscribes to, on either runtime, so they must agree. An app that shares its broker with others namespaces the topics in its `PubSub` adapter.'

const SCHEMA_RULE =
  'A JSON Schema rule: a value valid on one runtime is valid on the other. A different rule is a `pattern`.'

const LARGE_BODY =
  "How a long body for a library's schema is checked, so that a million wrong values cost no memory. The answer is the same."

const OWN_PARTS =
  "A header between Fyrqo's own parts (the build, the server, the client router), which ship together."

export const CLASSES: Record<string, DefaultClass> = {
  ...WORKERS,
  CDN_PURGE_CLOUDFLARE: fixed("Cloudflare's purge-by-tag API (`app.cdn`)."),
  CDN_PURGE_VERCEL: fixed("Vercel's invalidate-by-tag API (`app.cdn`)."),
  CDN_PURGE_NETLIFY: fixed("Netlify's purge API (`app.cdn`)."),
  CDN_NETLIFY_VARY_HEADER: fixed("The name of Netlify's header."),
  CDN_NETLIFY_NO_QUERY: fixed(
    "Netlify's header can't say that no parameter counts, so it names one that no address has.",
  ),
  STARTER_API_DIR: option('`--api-dir` during project setup, `create.apiDir` for generators.'),
  MULTIPART_HEADERS: fixed(
    'Per-part header limit shared by both multipart parsers. The request body and file limits can be lowered separately.',
  ),
  BUILD_REPORT: option('`fyrqo build --report summary|routes|files`'),
  TEST_START_TIMEOUT: option("`loadApp(root, { runtime: 'rust', startTimeout })` in `fyrqo/test`"),
  TEST_HOOKS_PATH: fixed(
    "Between `fyrqo/test` and the Rust server it builds for a test run (the `test` cargo feature), which ship together; production builds don't have it.",
  ),
  TEST_KEY_ENV: fixed(
    "Between `fyrqo/test` and the Rust server it starts, with a key made for each run; production builds don't read it.",
  ),
  // Set where they are used
  BUN_DOCKER_IMAGE: option('`rust({ docker: { bun } })`'),
  RUST_DOCKER_IMAGE: option('`rust({ docker: { image } })`'),
  RUST_DOCKER_USER: option('`rust({ docker: { user } })`'),
  CLOUDFLARE_TARGET: option('`cloudflare({ target })`'),
  STATIC_DIR: option('`staticAdapter({ dir })`'),
  CLOUDFLARE_DIR: option('`cloudflare({ dir })`'),
  CLOUDFLARE_RUN_WORKER_FIRST: option('`cloudflare({ runWorkerFirst })`'),
  CLOUDFLARE_REALTIME: option('`cloudflare({ realtime })`'),
  CLOUDFLARE_DEV_PERSIST: option('`cloudflare({ dev: { persist } })`'),
  CLOUDFLARE_WORKER_MAX_GZIP: option('`cloudflare({ maxGzip })` (paid plans allow more)'),
  CLOUDFLARE_COMPATIBILITY_DATE: option(
    '`compatibility_date` in your Wrangler config (a newer date is kept)',
  ),
  LAMBDA_ANSWER_MARGIN: fixed(
    "The time an AWS Lambda function needs to send its answer before the platform stops it. The function's timeout is yours to set.",
  ),
  CLOUDFLARE_CONDITIONS: fixed("Wrangler's own: packages name their entry for Workers with them."),
  VERCEL_EDGE_CONDITIONS: fixed('Packages name their entry for the Edge runtime with them.'),
  VERCEL_EDGE_MODULES: fixed('A fact of the runtime.'),
  VERCEL_EDGE_BUNDLED: fixed('Which of its Node modules Bun has whole in JavaScript.'),
  EXTENSION_DIR: option('`extension({ dir })`'),
  EXTENSION_ASSETS_PREFIX: option('`assetsPrefix` in the config'),
  EXTENSION_BROWSERS: option('`extension({ browsers })`'),
  EXTENSION_NAME_MAX: fixed("The browsers' limit for a manifest's `name`. The build warns."),
  EXTENSION_DESCRIPTION_MAX: fixed("The browsers' limit for a `description`. The build warns."),
  TAURI_ANDROID_BODY: fixed(
    'What an app on Android says of a request whose body the system drops.',
  ),
  CLOUDFLARE_ASSETS_BINDING: option('`assets.binding` in your Wrangler config'),
  CLOUDFLARE_HTML_HANDLING: option('`assets.html_handling` in your Wrangler config'),
  CACHE_PAGE: option('`export const cache` in a page, or `headers` in the config'),
  CACHE_GUARDED: option('`export const cache` in the page or endpoint, or `cache` in its `rules`'),
  REDIRECT_STATUS: option('`redirect(url, status)`'),
  CONTENT_TYPE_OPTIONS: option("`security.contentTypeOptions` (the value `preset: 'strict'` sets)"),
  REFERRER_POLICY: option("`security.referrerPolicy` (the value `preset: 'strict'` sets)"),
  FRAME_OPTIONS: option('`security.frameOptions` (the value `true` stands for)'),
  CROSS_ORIGIN_OPENER_POLICY: option(
    '`security.crossOriginOpenerPolicy` (the value `true` stands for)',
  ),
  CROSS_ORIGIN_RESOURCE_POLICY: option(
    '`security.crossOriginResourcePolicy` (the value `true` stands for)',
  ),
  PERMISSIONS_POLICY: option('`security.permissionsPolicy` (the value `true` stands for)'),
  CSP_DIRECTIVES: option('`security.csp` (the policy `true` stands for)'),
  OTLP_SEND_TIMEOUT: fixed(
    'Bound the lifetime of a telemetry export when the collector stops responding.',
  ),
  OTLP_RETRY_STATUSES: fixed('The OTLP/HTTP specification lists them.'),
  OTLP_TEXT: fixed(
    'What a visitor writes must not make a request that the collector refuses. The longest user agents of real browsers fit.',
  ),
  OTLP_RETRY_DELAY: fixed('The OTLP/HTTP specification asks for a growing pause after a failure.'),
  OTLP_RETRY_MAX_DELAY: fixed('Bound that pause, so a collector that is back is found soon.'),
  LOG_BUFFER_BYTES: fixed('Bound the memory of log lines nobody reads.'),
  LOG_FLUSH_MS: fixed('A reader of the log that stopped does not keep a server from its end.'),
  LOG_ERRORS: fixed('Bound one entry of the log when errors name each other as their cause.'),
  KEEP_ALIVE_TIMEOUT_LIMITED: option('server.limits.keepAliveTimeout'),
  CONNECTIONS_OVER: fixed(
    'Only for as long as a refusal takes. Fewer would cut off health checks in a flood of new connections.',
  ),
  CONNECTION_FIRST: fixed(
    'A visitor who has just come is not sent away for the next one. Longer, and silent connections could keep the places.',
  ),
  ACCEPT_RETRY_MS: fixed('Back off after a socket accept error to avoid a busy loop.'),
  ACCEPT_LOG_MS: fixed('Such errors come many times a second. One line a minute says all of it.'),
  CONNECTION_RUNS: fixed(
    'A form or a write runs to its end on the Rust server when its visitor leaves. This bounds how many one connection leaves behind.',
  ),
  HTTP3_HEADER_BYTES: fixed(
    'Bounds the memory of a request on the Rust server before the app sees it. Browsers and proxies keep headers far smaller.',
  ),
  HTTP3_HEADERS_AT_ONCE: fixed(
    'Bounds the memory of unfinished headers on the Rust server. A header block is there in a few packets, so a turn is short.',
  ),
  HTTP3_SILENCE: fixed(
    'QUIC does not tell a server that a client has all of an answer. Longer than any network is silent while data arrives.',
  ),
  COMPRESS_CACHE_ENTRY_BYTES: option(
    '`server.compression.cacheEntries`: more copies may take more memory',
  ),
  STATIC_AT_ONCE_BYTES: fixed(
    'Bounds the memory one visitor takes. Up to here, to read a file at once costs less than to send it in pieces.',
  ),
  DISK_LATE_MS: fixed(
    'Decides only how a file is read, never what is sent. A local disk takes far less, and a network disk more for each file.',
  ),
  DISK_LATE_FILES: fixed(
    'As `DISK_LATE_MS`. On a busy machine a process that waits for its processor looks like a slow disk, but not so often in a row.',
  ),
  DISK_LATE_WITHIN: fixed('As `DISK_LATE_FILES`.'),
  DISK_LATE_PAUSE: fixed(
    'As `DISK_LATE_MS`. A slow disk holds up the other requests once in this time, for one file.',
  ),
  COMPRESS_COPY_BYTES: fixed(
    'Bounds the memory one file takes. A larger one is compressed for each visitor as it is sent.',
  ),
  COMPRESS_COPY_WAIT: fixed(
    'How long a visitor waits for the best copy of a file, once after a start. Then the file comes at the dynamic quality.',
  ),
  COMPRESS_COPY_RUNS: fixed(
    'Leaves half of the threads Node has for zlib, file reads and DNS to other requests while the best copies are made after a start.',
  ),
  COMPRESS_COPY_PIECE: fixed(
    'How long a stop waits for a copy that is being made: a piece takes less than half a second at the best quality.',
  ),
  COMPRESS_INLINE_BYTES: fixed(
    'A page or answer up to this size compresses in a fraction of a millisecond, which holds up no other request.',
  ),
  LOADER_PROMISE_VALUES: fixed(
    'Bounds what the search for promises adds to a page with large data: about 5 microseconds. `defer` needs no search.',
  ),
  INIT_RETRY_MAX: fixed(
    'Bounds how long an instance stays out of service after what its `init` needs is back. `server.restartDelay` sets the first pause.',
  ),
  READY_LOST: fixed(
    'So many times `server.health.timeout`: long enough for a check that is only slow, and an answer that was lost keeps no server away for good.',
  ),
  START_RETRY_AFTER: fixed(
    'Tells a client when to try a server again that has not started yet: the next try of `init` is not known to it.',
  ),
  SHUTDOWN_RESERVE: fixed(
    'What a stop keeps of `server.shutdown.timeout` for its last steps, or a request or a job that takes all of it leaves them none.',
  ),
  SHUTDOWN_LOOK: fixed(
    'How soon a stop notices that the last answer is out. Bun has a count to look at, and no event.',
  ),
  SHUTDOWN_AGAIN: fixed(
    'Tells a second Ctrl+C from one key press that reaches a server twice: from the terminal and from the command that started it.',
  ),
  SIGNAL_WAIT: fixed(
    'Tells a stop from a start that fails, where a signal ends a worker before the main process has heard its own. Both come within milliseconds.',
  ),
  UNCAUGHT_TOLD: fixed(
    'Keeps a loop that fails each time from filling the disk with its lines. A line says how many errors were left out.',
  ),
  UNCAUGHT_WINDOW: fixed('As `UNCAUGHT_TOLD`: the time that this number is for.'),
  PORTABLE_STRING_LIMIT: fixed('Bound memory for a single string expansion in portable code.'),
  WEBSOCKET_FRAGMENTS: fixed('WebSocket message fragment safety limit'),
  WEBSOCKET_IDLE_TIMEOUT: fixed(
    'How long a connection is kept whose client is out of reach. One that is there answers a ping, whatever the app does.',
  ),
  PROXY_KEEP_ALIVE: fixed(
    'When the system asks a silent client of the built-in proxy whether it is still there. One that is notices nothing.',
  ),
  DENO_DRAIN_INTERVAL: fixed(
    'Deno says how much waits for a client, and has no event for what the client has taken. Nothing is asked while no message waits for that.',
  ),
  REALTIME_MESSAGE_COST: fixed(
    'About what a waiting message costs in memory, however short it is.',
  ),
  BODY_READ_PAUSE: fixed(
    'Work after the answer may read on; a body nobody reads any more holds up the next request on the connection.',
  ),
  CLEAR_PAGES_AHEAD: fixed(
    '`Clear-Site-Data` of the answer to a `POST`, `PUT`, `PATCH` or `DELETE` in document mode',
  ),
  IDEMPOTENCY_PENDING_TTL: fixed('maximum age in seconds of a pending idempotency marker'),
  IDEMPOTENCY_RETRY_AFTER: fixed(
    '`Retry-After` in seconds while the first request with the key runs',
  ),
  IDEMPOTENCY_KV_PREFIX: fixed(
    'A key in `ctx.kv` that servers of both runtimes share. Give the app a `ctx.kv` of its own to keep it apart.',
  ),
  IDEMPOTENCY_MAX_ENTRIES: fixed(
    'Guards the memory of a server whose `ctx.kv` is in memory. A stored driver (`data.kv`) has no such limit.',
  ),
  IDEMPOTENCY_MAX_BYTES: fixed('As `IDEMPOTENCY_MAX_ENTRIES`, for large answers.'),
  IDEMPOTENCY_TTL: option('`export const idempotent = { ttl }` in the route'),
  WEBHOOK_TOLERANCE: option('`verifyWebhook(request, secret, { tolerance })`'),
  WEBHOOK_REPLAY_MAX_ENTRIES: option(
    "`verifyWebhook(request, secret, { store })`: a store of the app's own (`ctx.kv`) keeps as many as it holds",
  ),
  WEBHOOK_ID_PREFIX: option('`sign(payload, secret, { id })`'),
  LOG_REDACT: option('`server.logs.redact` adds names to these'),
  STRICT_CSP_DIRECTIVES: option("`security.csp` directives change them under `preset: 'strict'`"),
  ISLAND_SUBMIT_TIMEOUT: fixed(
    'How long a press waits for the code of its island before the browser sends the form itself. Few visitors wait longer without an answer.',
  ),
  STORE_VERSION: option('`persist.version` in `defineStore`'),
  STORE_DEBOUNCE: option('`persist.debounce` in `defineStore`'),
  RESOURCE_STALE_TIME: option('`staleTime` in `resource`'),
  RESOURCE_GC_TIME: option('`gcTime` in `resource`'),
  RESOURCE_MAX_ENTRIES: option('`maxEntries` in `resource`'),
  RESOURCE_RETRY: option('`retry` (or `retry.count`) in `resource`'),
  RESOURCE_RETRY_DELAY: option('`retry.delay` in `resource`'),
  RESOURCE_RETRY_MAX_DELAY: option('`retry.delay` in `resource`'),
  RPC_MAX_VALUES: option('`maxValues` in `unaryRpc()`'),
  CLIENT_RETRY_LIMIT: option('`backoff({ limit })` in `fyrqo/client`'),
  CLIENT_RETRY_DELAY: option('`backoff({ delay })` in `fyrqo/client`'),
  CLIENT_RETRY_MAX_DELAY: option('`backoff({ maxDelay })` in `fyrqo/client`'),
  CLIENT_RETRY_AFTER_MAX: option('`backoff({ maxRetryAfter })` in `fyrqo/client`'),
  CLIENT_RETRY_METHODS: option('`backoff({ methods })` in `fyrqo/client`'),
  CLIENT_RETRY_STATUSES: option('`backoff({ statuses })` in `fyrqo/client`'),
  STORE_GUARD_MESSAGE: option('`guard: { message }` in `defineStore`'),
  STORE_HISTORY_LIMIT: option('`limit` in `history()`'),
  STORE_HISTORY_GROUP_MS: option('`groupMs` in `history()`'),
  IMAGE_WORKER_BYTES: fixed(
    'Measured: what an encoder takes. With the free memory it says how many pictures are converted at once.',
  ),
  IMAGE_WORKER_PIXEL_BYTES: fixed(
    'Measured: what each pixel of a picture takes in an encoder, for the same count.',
  ),
  IMAGE_PREFIX: option('`assetsPrefix` (encoded images are in its `img/` folder)'),
  FETCH_USER_AGENT: option("a call's own `User-Agent` header (`fetch(url, { headers })`)"),
  FETCH_ACCEPT_ENCODING: option(
    "a call's own `Accept-Encoding` header (`fetch(url, { headers })`)",
  ),
  I18N_CHUNK_PREFIX: option('`assetsPrefix` (catalog chunks are in its `i18n/` folder)'),

  // Fixed by design
  PREVIEW_HOST: fixed(
    'Local preview binds one loopback address so an occupied port cannot silently select another interface. Production hosts are configurable.',
  ),
  LOG_REDACTED: fixed('What log readers search for; the same from both servers.'),
  COOKIE_MAX_BYTES: fixed(
    "What browsers take in one cookie (RFC 6265bis). `sessions({ store: 'kv' })` keeps larger sessions on the server.",
  ),
  SESSION_COOKIE_FULL: fixed(
    'When `fyrqo dev` warns, before a session is too large for its cookie.',
  ),
  SESSION_KV_PREFIX: fixed(
    'Where a stored session is, so an app can end one by deleting its key; both runtimes use the same keys.',
  ),
  SESSION_SECRET_LENGTH: fixed(
    'A shorter one could be guessed. It is what the docs of SESSION_SECRET ask for.',
  ),
  SESSION_OWNER_PREFIX: fixed(
    "Where the mark of a person's sessions is; both runtimes and every server of the app use the same keys.",
  ),
  SESSION_OWNER_LENGTH: fixed('An owner is an id. It is in the cookie of each of their sessions.'),
  SESSION_CLOCK_SKEW: fixed(
    'More than the clocks of two servers of an app differ, so that no ended session outlives the mark that ends it.',
  ),
  SOURCEMAP_DIR: fixed(
    "A folder of `outDir` that is never served; error reporters' upload steps look for it there.",
  ),
  CLIENT_TSCONFIG: fixed(
    'A file of `.fyrqo` that `fyrqo sync` writes: `tsconfig.json` refers to it by this name.',
  ),
  DECLARATIONS_DIR: fixed(
    'A folder of `.fyrqo` that `fyrqo sync` writes, and the generated types point into.',
  ),
  SBOM_FILE: fixed(
    'A file of `outDir` that is never served; a CI step that attests or uploads the SBOM looks for it there.',
  ),
  CSP_NONCE_SOURCE: fixed(
    "The placeholder both runtimes replace with each request's nonce; not a valid nonce, so a host that doesn't replace it drops only that source.",
  ),
  ENV_ROUTES_INCLUDE: fixed(ENV_NAME),
  ENV_ROUTES_EXCLUDE: fixed(ENV_NAME),
  ENV_RUNTIME: fixed(ENV_NAME),
  ENV_STAGE: fixed(ENV_NAME),
  ENV_WORKERS: fixed(ENV_NAME),
  ENV_SUPERVISOR: fixed('Goes from a server to the workers it starts, and is read by them alone.'),
  BUN_FETCHES_ENV: fixed(
    "Bun's name for it. Set in the environment, it holds in place of `BUN_FETCHES`.",
  ),
  FILES_TOUCHED_EVERY: fixed('far below the days after which a system deletes a file'),
  BUN_FETCHES: option('the environment variable `BUN_CONFIG_MAX_HTTP_REQUESTS`'),
  LISTEN_BACKLOG: fixed(
    "No limit of Fyrqo's: the system has one, on Linux `net.core.somaxconn`. Bun has 512 of its own.",
  ),
  LISTEN_SOCKETS: fixed(
    'It costs an idle server nothing in a turn, and more of them make no difference that was measured.',
  ),
  LISTEN_SOCKETS_NODE: fixed("Node's: the version that brought `reusePort`."),
  PROFILE_CPU_SECONDS: option('the request: `?cpu=<seconds>` (this is `?cpu` alone)'),
  PROFILE_CPU_SAMPLE_US: fixed(
    "V8's own interval, and 1 kHz for pprof: fine enough for a request's code paths, light enough for production; the same on both runtimes.",
  ),
  ENV_PORT: fixed('The variable hosts set for the port to listen on.'),
  ENV_TLS_CERT: fixed(ENV_NAME),
  ENV_TLS_KEY: fixed(ENV_NAME),
  ENV_WORK_DIR: fixed(
    "The variable Fyrqo's Rust macros read to find a work folder that is not `.fyrqo`. `.cargo/config.toml` names it.",
  ),
  ENV_RUST_FOUND: fixed(
    "The variable Fyrqo's Rust macros read to compare what they stand on with what the build found. The CLI sets it for its own builds.",
  ),
  ENV_HOST: fixed('The variable hosts set for the address to listen on.'),
  JS_EXTENSIONS: fixed('Fyrqo compiles TypeScript only, so that every app is typed.'),
  RUST_CACHE_REST: fixed(
    'How long the results of a build are safe from the cleaning, and how often it looks: `rust.cacheBytes` decides what stays.',
  ),
  RUST_WORKER_CRATE: fixed('The version of workers-rs the generated Worker code is written for.'),
  RUST_WORKER_FEATURES: fixed('The workers-rs features the generated Worker code uses.'),
  CLOUDFLARE_CONFIG_FILES: fixed(
    "Wrangler's own file names, in the order Wrangler looks for them.",
  ),
  CLOUDFLARE_COMPATIBILITY_FLAGS: fixed(
    'The output needs `nodejs_compat` (streaming islands). Your own flags are kept beside it.',
  ),
  CLOUDFLARE_NOT_FOUND_HANDLING: fixed(
    'A missing file must reach the Worker, which renders your `+404` page.',
  ),
  CLOUDFLARE_ROUTE_RULES_MAX: fixed("Cloudflare's own limit on route rules."),
  CLOUDFLARE_ROUTE_RULE_LENGTH: fixed("Cloudflare's own limit on the length of a route rule."),
  HOST_DOT_FILES: fixed('The names by which hosts find their own files.'),
  CLOUDFLARE_HEADER_RULES_MAX: fixed("Cloudflare's own limit on the rules of `_headers`."),
  VERCEL_ISR_RUNTIME: option(
    '`vercelAdapter({ isr: { runtime } })` chooses the Node runtime of public prerender functions.',
  ),
  VERCEL_STATIC_HEADERS: fixed(
    "What Vercel's CDN sends with a static file on its own. The build stops when `headers` removes one of them from a static file, since a Vercel route cannot.",
  ),
  CLOUDFLARE_CHANNELS_CLASS: fixed(
    'Renaming a Durable Object class needs a migration, so the name is stable.',
  ),
  CLOUDFLARE_CHANNELS_BINDING: fixed('The binding of the Durable Object class above.'),
  CHANNEL_PREFIX: fixed(CHANNEL_PROTOCOL),
  CHANNEL_TOKEN_HEADER: fixed(CHANNEL_PROTOCOL),
  REALTIME_HANDSHAKE_TIMEOUT: fixed(
    'Only when a client goes on with SSE. `transport` picks one transport, and then nothing is timed.',
  ),
  PEER_FIRST_OFFER: fixed(
    'How long `peer()` with `initiator: false` waits for the first offer of the other side before it sends its own. With `initiator: true` it waits for nothing.',
  ),
  REALTIME_CLOSE_TIMEOUT: fixed(
    '`close()` returns at once. This only ends a connection whose other side takes nothing.',
  ),
  REALTIME_RETRY_AFTER: fixed(
    'A hint for other clients. `connect()` waits longer after each try, whatever it says.',
  ),
  PUBSUB_STORE_TOPIC: fixed(PUBSUB_TOPICS),
  PUBSUB_CHANNEL_TOPIC: fixed(PUBSUB_TOPICS),
  CHANNEL_LOCALS_HEADER: fixed(CHANNEL_PROTOCOL),
  CHANNEL_VISITOR_HEADER: fixed(CHANNEL_PROTOCOL),
  PRERENDER_ORIGIN: option('`app.site`, `staticAdapter({ origin })`'),
  CACHE_STATE_HEADER: fixed(OWN_PARTS),
  ISR_STATES: fixed(OWN_PARTS),
  ROUTE_HEADER: fixed(OWN_PARTS),
  TIMING_HEADER: fixed(OWN_PARTS),
  SERVER_TIMING_PHASES: fixed(
    "The names browsers and tools show for a request's phases; both runtimes write the same ones, in this order.",
  ),
  CACHE_READ_TIMEOUT: fixed(
    'How many milliseconds a request waits for `app.cache.store`. Then the page is rendered. A store of your own can give up sooner.',
  ),
  CACHE_WRITE_TIMEOUT: fixed(
    'How many milliseconds a write to `app.cache.store` may take before it counts as failed. No visitor waits for it.',
  ),
  CACHE_WRITE_INTERVAL: fixed(
    'Workers KV takes one write per second to a key. The copies in every cache store get that pace, and the server answers from the newest one meanwhile. A session that KV refuses as too soon is written again after this many milliseconds.',
  ),
  CACHE_UNSHARED_TIME: fixed(
    'After an answer that nobody may share, each visitor of that page gets a render of their own. After this many milliseconds, or after the first answer that could be shared, the server tries for a copy again.',
  ),
  KV_WRITE_TRIES: fixed(
    'How often a changed session, or the note of an `Idempotency-Key`, is written when Workers KV refuses it as too soon. Then the request fails.',
  ),
  SHARED_RUN_TIMEOUT: fixed(
    'One request renders a page with `revalidate` for all who wait for it. After this many milliseconds, another one renders it anew.',
  ),
  SHARED_RUN_SILENCE: fixed(
    'On a Rust Worker, one request does the work that several wait for (`init`, the render of a page with `revalidate`), and gives a sign of life every second. After this many milliseconds without one, another request begins the work anew.',
  ),
  WRITE_TURN_TIMEOUT: fixed(
    'How many milliseconds a request may keep other writes of the same session waiting. Then the next one goes on.',
  ),
  CACHE_TTL_MAX: fixed(
    'How many seconds a store that expires its entries keeps a copy that has no end, so the copies of old builds leave it.',
  ),
  CACHE_BUILTIN: fixed(
    'The documents change with each build: browsers ask again every time, and get a 304 when unchanged.',
  ),
  DEV_BATCH_MS: fixed(
    'The dev watcher groups notifications for one save without delaying continuous edits indefinitely.',
  ),
  DEV_PATH_PREFIX: fixed(OWN_PARTS),
  DEV_TARGETS_DELAY: fixed(
    'Joins the edits of one moment into one check, which runs beside the app.',
  ),
  DUORYN_OWN_SOCKET: fixed(OWN_PARTS),
  DEV_SOCKET_LOOK: fixed(
    'A look at a file while a server starts on this machine, not at each request.',
  ),
  API_WRAPPER_PREFIX: fixed(
    'A name between the `fyrqo-macros` crate and the build, which ship together.',
  ),
  NOT_PUBLIC: fixed(
    'The special-purpose ranges of the IANA registries, which `fetchPublic` refuses.',
  ),
  NAT64_PREFIX: fixed('Where RFC 6052 puts the IPv4 internet for a network without IPv4.'),
  EXPORT_WRAPPER_PREFIX: fixed(
    'A name between the `fyrqo-macros` crate and the build, which ship together.',
  ),
  SQLITE_KV_SWEEP_WRITES: fixed('Amortize indexed cleanup of expired keys in both runtimes.'),
  SQLITE_BUSY_TIMEOUT: fixed('How long a write to a SQLite file waits for another writer.'),
  SQLITE_BUSY_PAUSE: fixed(
    'The longest pause between two tries while another process writes to a SQLite file.',
  ),
  DATA_FILES_TEMP_AGE: fixed(
    'From this age on, a temporary file of `ctx.files` was left by a crash and is removed.',
  ),
  SCHEMA_MAX_ISSUES: fixed('Bounded error response on both runtimes.'),
  SCHEMA_LARGE_BODY: fixed(LARGE_BODY),
  SCHEMA_SAMPLE: fixed(LARGE_BODY),
  SCHEMA_MAX_DEPTH: fixed(
    'How many lists and objects inside each other a check goes through, on both runtimes.',
  ),
  JOBS_CRON_CATCHUP: fixed(
    "How far back a call of the host's scheduler looks for a missed run, where all instances share the locks.",
  ),
  SCHEMA_FORMAT_EMAIL: fixed(SCHEMA_RULE),
  SCHEMA_FORMAT_UUID: fixed(SCHEMA_RULE),
  SCHEMA_FORMAT_URI: fixed(SCHEMA_RULE),
  SCHEMA_FORMAT_DATE: fixed(SCHEMA_RULE),
  SCHEMA_FORMAT_DATE_TIME: fixed(SCHEMA_RULE),
  SCHEMA_NUMERIC: fixed(SCHEMA_RULE),
  SCHEMA_PATTERN_CACHE: fixed(
    'A bound on memory, not on behaviour: a pattern past it still validates, compiled again on each use.',
  ),
  NAV_HEADER: fixed(OWN_PARTS),
  CORS_PROBE_HEADER: fixed('Never leaves the process: set and removed again on the same response.'),
  SERVICES_WORK_DIR: option('`workDir`: each service works in `<workDir>/services/<name>`.'),
  SERVICE_FILE: fixed(
    'Read by `fyrqo start` and `start()` in the folder `fyrqo build` wrote: both ship together.',
  ),
  SERVICE_DOCUMENT_FILE: fixed(
    "In the work folder, between one service's build and its siblings' reference pages: both ship together.",
  ),
  START_PARENT_ENV: fixed(
    'Between `fyrqo start` and the processes it runs, which ship together; never set by hand.',
  ),
  FORWARDED_PREFIX_HEADER: fixed(
    'The de facto header proxies set for a stripped path prefix; `fyrqo dev` sets it as they do.',
  ),
  CHANNEL_TOKEN_BYTES: fixed(
    '256 bits of randomness for a session token: a security floor, not a preference.',
  ),
  FAVICON_SIZES: fixed(PLATFORM_ICONS),
  APPLE_TOUCH_ICON_SIZE: fixed(PLATFORM_ICONS),
  PWA_ICON_SIZES: fixed(PLATFORM_ICONS),
  EXTENSION_ICON_SIZES: fixed(PLATFORM_ICONS),
  TAURI_ICON_SIZES: fixed(PLATFORM_ICONS),
  TAURI_ICO_SIZES: fixed(PLATFORM_ICONS),
  TAURI_ICNS_SIZES: fixed(PLATFORM_ICONS),
  ICON_MIN_SOURCE: fixed(
    'The largest icon drawn is 512 pixels, and a smaller PNG source would be blurred.',
  ),
  SERVICE_PARALLEL: option('`--parallel=N` on dev, preview and build'),
  I18N_MIN_COVERAGE: option('`fyrqo i18n check --min <percent>`'),
  I18N_DYNAMIC_BYTES: option(
    '`translate(text, { maxBytes })` bounds a single explicit dynamic translation.',
  ),
  I18N_LEASE_MS: option(
    '`translationStore({ leaseMs })` and `fileTranslationStore(path, { leaseMs })`.',
  ),
  I18N_EDIT_BYTES: fixed(
    'The loopback dev editor accepts one bounded URL-encoded message per form. Larger edits use the catalog file.',
  ),
  I18N_RETRY_DELAY_MS: fixed(
    'Initial pause between translation provider requests. Configure retries on i18n.ai.',
  ),
  I18N_RETRY_MAX_MS: fixed(
    'Upper bound on the exponential pause between translation provider requests.',
  ),
  I18N_FUZZY_PAIRS: fixed(
    'Caps candidate pairs during optional fuzzy matching of changed catalog text.',
  ),
  I18N_FUZZY_CELLS: fixed(
    'Caps edit-distance work during optional fuzzy matching of changed catalog text.',
  ),
  I18N_REPORTS: fixed(
    'Bounds what texts without a catalog entry can write into the log of dev and prerendering, each once.',
  ),
  I18N_PO_WIDTH: fixed(
    "The width gettext's own tools wrap at, so catalogs don't change when they rewrite them.",
  ),
  I18N_RTL: fixed(
    'A list of facts (languages written right to left) for runtimes without `Intl.Locale#getTextInfo`.',
  ),

  I18N_UNLOCALIZED: fixed(
    "Fyrqo's reserved protocol routes keep their URLs in every locale. The build detects endpoint folders and `i18n.unlocalized` adds application prefixes (RFC 0019).",
  ),

  // Jobs (RFC 0023)
  JOB_ATTEMPTS: option('`job({ retry: { attempts } })`'),
  JOB_BACKOFF: option('`job({ retry: { backoff } })`'),
  JOB_MIN_DELAY: option('`job({ retry: { minDelay } })`'),
  JOB_MAX_DELAY: option('`job({ retry: { maxDelay } })`'),
  JOB_TIMEOUT: option('`job({ timeout })`'),
  JOB_CONCURRENCY: option('`job({ concurrency })`'),
  JOB_OVERLAP: option('`job({ overlap })`'),
  JOBS_FAILED_LIST: option('`ctx.jobs.failed(limit)`'),
  ENV_JOBS: fixed(ENV_NAME),
  ENV_BUN: fixed(ENV_NAME),
  BESIDE_SOCKET_ENV: fixed('Between a Rust server and the Bun it starts, which ship together.'),
  BESIDE_SHARE_ENV: fixed('Between a Rust server and the Bun it starts, which ship together.'),
  BESIDE_LAST_WORDS: fixed(
    'The end of a program that is gone already. Only one that has started another one takes that long.',
  ),
  BESIDE_START_TIMEOUT: fixed(
    'Ends the start of a Rust server whose JavaScript never gets ready. Loading modules takes less than a second.',
  ),
  BESIDE_ERROR_NAMES: fixed(
    'Bounds what names made up at run time can take. The errors of an app and its packages have far fewer.',
  ),
  BESIDE_FRAME_BYTES: fixed(
    'Bounds the memory of one call between a Rust server and its JavaScript. Three times the default limit of a request body.',
  ),
  DUORYN_ERROR: fixed('What code compares `e.name` with. The generated types name it too.'),
  DUORYN_SERVER_LEAST: fixed(
    'What an older release of Duoryn can not do, which no option changes.',
  ),
  DUORYN_ARM64_LEAST: fixed('What an older release of Duoryn can not do, which no option changes.'),
  DUORYN_LONGEST: fixed('The longest time that Duoryn itself can limit a process to.'),
  DUORYN_START_TIMEOUT: fixed(
    'A Duoryn program starts within a few milliseconds: one that takes this long never will.',
  ),
  DUORYN_IDLE: fixed(
    'A process without work costs about 2 MB and starts again within milliseconds: neither side of it needs a choice.',
  ),
  DUORYN_MOMENT: fixed(
    'Ten times what a thread takes to begin such a call, so little is lost by one that begins again, and other requests of the thread wait for no more than that.',
  ),
  DUORYN_AHEAD: fixed(
    'Past 16 calls on the way to one process, the wait between two of them is too small a part of a call to win more.',
  ),
  DUORYN_AHEAD_TIME: fixed(
    'Short calls alone win by it: a longer one is worth the way there and back, and holds up those behind it.',
  ),
  DUORYN_AHEAD_BYTES: fixed(
    'Sixteen such calls fit into the buffer of a local socket, so that writing them never waits for the program.',
  ),
  DUORYN_AHEAD_PATIENCE: fixed(
    'Ten times what the calls of a process should take together. Those behind a slower one go to another process then.',
  ),
  DUORYN_TAKE_BACK: fixed(
    'Between a server and the Duoryn program it starts, which one build writes.',
  ),
  DUORYN_SAID: fixed(
    'Bounds memory only. What is longer is shown all the same, and the reason of a stop is a few lines.',
  ),
  DUORYN_MARK: fixed('Between a server and the Duoryn program it starts, which one build writes.'),
  DUORYN_FILES: fixed('Between a server and the Duoryn program it starts, which one build writes.'),
  DUORYN_BEGUN: fixed('a file that the server and its program know, and nobody else sees'),
  DUORYN_GIVEN: fixed('a file that the server and its program know, and nobody else sees'),
  DUORYN_COPIES: fixed('a folder that the server and its program know, and nobody else sees'),
  DUORYN_SHELF: fixed('As `DUORYN_COPIES`.'),
  DUORYN_SHELVED: fixed('As `DUORYN_COPIES`.'),
  DUORYN_SHELF_KEY: fixed(
    'a file system takes no longer names. The JavaScript answers a longer address',
  ),
  DUORYN_FILE_TABLE: fixed(
    'Names a file in the private folder that the server and its Duoryn program share.',
  ),
  DUORYN_FILE_KEPT: fixed(
    'Bounds memory only. A longer file is sent from the disk, which is no slower.',
  ),
  DUORYN_FILES_PART: fixed('Bounds memory only. The files that do not fit are sent from the disk.'),
  DUORYN_FILES_KEPT_ENV: fixed('As `DUORYN_BEHIND`.'),
  DUORYN_FILE_SETTLED: fixed(
    'Decides only what is kept: a file as new as this is sent from the disk.',
  ),
  DUORYN_MAIN: fixed('Names a file of the generated program. No app has a file of that name.'),
  DUORYN_MOST_WORKERS: fixed('More than these Duoryn does not start.'),
  DUORYN_BODY_LIMIT: fixed(
    'More than this Duoryn does not take. `server.limits.bodyBytes` sets less.',
  ),
  DUORYN_SHORT_BODY: fixed(
    'Decides only whether a request has a timer of its own. A body this short is read and checked in no time.',
  ),
  DUORYN_SERVER_SECONDS: fixed(
    'More than this Duoryn does not know. An endpoint has `server.limits.requestTimeout`.',
  ),
  DUORYN_PATIENCE: fixed(
    "Added to `server.limits.requestTimeout`, so that the JavaScript's own error comes before that of the program.",
  ),
  DUORYN_KEPT: fixed(
    'Bounds memory only, as `duoryn.waiting`: the places of compiled routes that wait, while the JavaScript is slow.',
  ),
  DUORYN_CALLS: fixed('Where numbers begin that only the program sees.'),
  DUORYN_LANES: fixed('More processes with the JavaScript are asked over HTTP, as before.'),
  DUORYN_CALL_PLACES: fixed(
    'Bounds memory only: a request that finds no place goes over HTTP. `duoryn.waiting` limits how many there are.',
  ),
  DUORYN_LANE_READERS: fixed('Measured: more of them give no more answers.'),
  DUORYN_LANE_BYTES: fixed('A longer request goes over HTTP, and a longer answer in parts.'),
  DUORYN_LANE_READ: fixed('Decides only how the reads are cut.'),
  DUORYN_LANE_TOLD: fixed('Decides only how often the JavaScript hears how far an answer is.'),
  DUORYN_LANE_WINDOW: fixed('Bounds the memory of one long answer whose visitor is slow.'),
  DUORYN_LANE_AGAIN: fixed('Until the JavaScript has started again its requests go over HTTP.'),
  DUORYN_LANE_WAIT: fixed(
    'How soon a reader sees that the server stops. An answer wakes it at once.',
  ),
  DUORYN_LANE_SWEEP: fixed(
    'Counts are right again so long after a process of the program has died.',
  ),
  DUORYN_LANE_ASK: fixed('How soon the JavaScript hears that a visitor has gone.'),
  DUORYN_LANE_ASKS: fixed(BETWEEN_US),
  DUORYN_LANE_ANSWERS: fixed(BETWEEN_US),
  DUORYN_FRAME_WHOLE: fixed(BETWEEN_US),
  DUORYN_FRAME_BEGINS: fixed(BETWEEN_US),
  DUORYN_FRAME_PART: fixed(BETWEEN_US),
  DUORYN_FRAME_ENDS: fixed(BETWEEN_US),
  DUORYN_FRAME_BREAKS: fixed(BETWEEN_US),
  DUORYN_FRAME_WAITS: fixed(BETWEEN_US),
  DUORYN_FRAME_SENT: fixed(BETWEEN_US),
  DUORYN_FRAME_LEFT: fixed(BETWEEN_US),
  DUORYN_LANE_SOCKET: fixed(BETWEEN_US),
  DUORYN_WAITING_PART: option('`duoryn.waiting`'),
  DUORYN_WAITING_PROCESSES: option('`duoryn.waiting`'),
  DUORYN_WAITING_MOST: fixed('More than these Duoryn does not let wait.'),
  DUORYN_WAITING_ENV: fixed('As `DUORYN_BEHIND`. The config has `duoryn.waiting`.'),
  DUORYN_WHOLE: fixed('Bounds memory only. A longer answer is passed on while it comes.'),
  DUORYN_PIECE: fixed('What a buffer of a local socket holds: more at once is no faster.'),
  DUORYN_HEAD: fixed('Decides only how the first read is cut. A longer head is read on.'),
  DUORYN_CONNECTIONS: fixed(
    'More than one server can hold, so that it never closes one that it needs again.',
  ),
  DUORYN_TRIES: fixed('Two seconds in all, in which JavaScript that stopped has started again.'),
  DUORYN_PAUSE: fixed('As `DUORYN_TRIES`.'),
  DUORYN_LOOK: fixed(
    'How soon a request ends whose visitor has gone. An answer is passed on at once all the same.',
  ),
  DUORYN_DEEPEST: fixed(
    'A deeper body goes to the JavaScript, which answers it as without Duoryn.',
  ),
  DUORYN_GATE: fixed(
    'As `DUORYN_BEHIND`. The config has `server.reserve` and the options beside it.',
  ),
  DUORYN_GATE_INTERVAL: fixed('As `DUORYN_BEHIND`. The config has `server.reserveInterval`.'),
  DUORYN_SHARED: fixed(
    'A place in the memory of the program, away from those that a `.duo` file uses first.',
  ),
  DUORYN_NOTES: fixed('As `DUORYN_SHARED`: what a process knows of its request.'),
  DUORYN_LINES: fixed('As `DUORYN_SHARED`: what the code of a request writes to the log.'),
  DUORYN_LINE_PLACES: fixed('64 KB of lines wait for an answer. Longer ones are written at once.'),
  DUORYN_ZONE: fixed('As `DUORYN_BEHIND`. The time zone is that of the machine.'),
  DUORYN_LOG: fixed('As `DUORYN_BEHIND`. The config has `server.logs`.'),
  DUORYN_COUNTS: fixed('As `DUORYN_SHARED`: where the counts of answers begin.'),
  DUORYN_COUNT_PLACES: fixed(
    'Far more than an app has routes, methods and statuses together. An answer past that is in the total only.',
  ),
  DUORYN_COUNT_BOUNDS: fixed(
    'What fits beside the counts. With more buckets the JavaScript answers all requests.',
  ),
  DUORYN_METRICS: fixed('As `DUORYN_BEHIND`. The config has `server.metrics`.'),
  DUORYN_SLOW: fixed('As `DUORYN_BEHIND`. The config has `server.profile.slow`.'),
  DUORYN_TRACES: fixed('As `DUORYN_BEHIND`. The config has `server.telemetry`.'),
  DUORYN_SAMPLE_PARTS: fixed('Finer than a share of traces needs to be.'),
  DUORYN_COUNTED: fixed('As `DUORYN_COPIES`.'),
  DUORYN_COUNTS_INTERVAL: fixed('Far more often than a scraper asks.'),
  DUORYN_LIMITS: fixed('As `DUORYN_SHARED`: where the counts of rate limits begin.'),
  DUORYN_LIMIT_PLACES: fixed(
    'The visitors that the program counts at once: a million, in 16 MB at most. After that a new one takes the place of the count that ends first.',
  ),
  DUORYN_LIMIT_WAYS: fixed('How many places a count may take. It decides how evenly they fill up.'),
  DUORYN_LIMIT_MOST: fixed('How far a count goes: past any limit that an app would set.'),
  COUNTED_HEADER: fixed('As `PEER_HEADER`.'),
  ACTED_HEADER: fixed('As `PEER_HEADER`.'),
  DUORYN_SHARES: fixed('As `DUORYN_SHARED`: the fewest that Duoryn shares.'),
  DUORYN_QUICK: fixed(
    'Far more than a short answer takes, and so little that thousands of them fit into a second of each processor.',
  ),
  DUORYN_NAP: fixed(
    'How soon a waiting request sees another rate. One whose turn comes sooner sleeps shorter.',
  ),
  DUORYN_PROGRAM: fixed('Names a file of the build, which its own entry starts.'),
  DUORYN_FRONT: fixed('Names a file of the build, which the Rust server beside it starts.'),
  DUORYN_BEHIND: fixed(
    'Between the entry of a build and the program it starts, which one build writes.',
  ),
  DUORYN_BEHIND_COUNT: fixed('As `DUORYN_BEHIND`.'),
  DUORYN_WORKERS_ENV: fixed('As `DUORYN_BEHIND`. The config has `duoryn.workers`.'),
  DUORYN_ALL_BEHIND: fixed('As `DUORYN_BEHIND`.'),
  DUORYN_SOCKET_ENV: fixed('As `DUORYN_BEHIND`, for the processes with the JavaScript.'),
  DUORYN_LISTENS: fixed('As `DUORYN_BEHIND`: the first line of the program.'),
  PEER_HEADER: fixed('Between the program and the JavaScript beside it. No visitor can send it.'),
  BESIDE_BUSY_EVERY: fixed(
    'How fast a server gets more processes for its JavaScript; `backend.processes` says how many there are.',
  ),
  BESIDE_BUSY_SHARE: fixed(
    'What busy means for `backend.processes: auto`; a number there turns it off.',
  ),
  BESIDE_WINDOW: fixed(
    'Bounds what a stream of a JavaScript route holds for a slow visitor. Four pieces of 64 KiB, so a fast one does not wait.',
  ),
  JOBS_LEASE_MARGIN: fixed(
    "Added to a job's own `timeout` before another instance may take it again: room for a slow queue, not a limit on the job.",
  ),
  JOBS_QUEUE_TIMEOUT: fixed(
    "How long one statement of the queue may take: under the margin of a job's lease, so a claimed job starts while its lease covers its `timeout`. A driver with a limit of its own fails sooner.",
  ),
  JOBS_QUEUE_PATIENCE: fixed(
    'When the runner asks the queue its next question beside one that takes its time: long for a statement on an index, short for the jobs behind it.',
  ),
  JOBS_NOTE_PAUSE: fixed(
    'The first pause before the queue is asked again to note what a run did. A job that has ended must not run again because its database was away for a moment.',
  ),
  JOBS_UNKNOWN_EVERY: fixed(
    'How often the queue is looked through for names that the build does not have: it reads every queued row once.',
  ),
  JOBS_UNKNOWN_KEPT: fixed(
    'How long such a job waits for a build that has it. It is a dead letter afterwards, which `ctx.jobs.retry()` queues again.',
  ),
  JOBS_SCHEDULE_KEY: fixed(
    "Fyrqo's own `key`, beside those the app sends with: every instance and both runtimes must use the same one.",
  ),
  JOBS_TABLE: fixed(
    "The `database` driver's table: every instance and both runtimes must find the same one. An app that wants another layout writes its own `JobQueue`.",
  ),
  JOBS_LOCK_TABLE: fixed(
    "The `database` driver's lock table, for the same reason as its jobs table.",
  ),
  JOBS_LOCK_TTL: fixed(
    'How long a schedule tick stays claimed after the next one: longer than any instance takes to see a tick, so it runs once, and short enough that the table does not grow.',
  ),
  JOBS_SCHEDULE_TTL: fixed(
    'How long a schedule counts as known: longer than any pause of an app. It is one row for each schedule.',
  ),
  JOBS_KEY_PREFIX: fixed(
    "The `ctx.kv` keys the `cloudflare-queues` driver keeps a job's `key` under: Fyrqo's own, apart from the app's.",
  ),
  JOBS_METRICS_BUCKETS: fixed(
    'What a dashboard over several apps can compare; from a job that only writes a row to one of half an hour.',
  ),
  JOBS_COUNT_TIMEOUT: fixed(
    'A scraper has its own limit, often 10 seconds: the other metrics come in time without the count of the queue.',
  ),
  JOBS_CRON_PATH: fixed(
    "One of Fyrqo's own paths (`/_fyrqo/…`): the build writes it into the host's cron config, so it must not move under it.",
  ),
  JOBS_CRON_SECRET_ENV: fixed('The variable Vercel sends as the bearer token of its cron calls.'),
  JOBS_ZONE_YEARS: fixed(
    "How far ahead the build writes a time zone's offsets for the Rust runtime; the next build writes them again.",
  ),
  NAV_FOCUS_MAX_ENTRIES: fixed(
    "How many pages back the client router remembers what had the focus. A browser keeps about as many entries of a tab's history, so more would never be asked for.",
  ),
  NAV_STEP_TIMEOUT: fixed(
    'How long the client router waits for a history step of its own that the browser never delivered. It only ends a wait that would otherwise never end; a browser delivers the step within a few milliseconds.',
  ),
  NAV_FRAME_TIMEOUT: fixed(
    'How long the client router waits for the frame its animation begins with. It only ends a wait that has no end while the browser draws nothing (a covered window, a busy graphics process): the page then changes without the animation.',
  ),
}
