/**
 * The single source of truth for everything the TypeScript build writes and both runtimes read:
 * the files in `dist/server/*.json` and the realtime wire protocol.
 *
 * `bun run gen` turns these into `src/types.ts` (TS), `schema.json` (JSON Schema 2020-12) and
 * `spec.rs` in the `fyrqo` / `fyrqo-server` crates (serde). Never edit those by hand.
 *
 * Each top-level entry is `{ schema, crate }`: `crate` says which crate gets the Rust type
 * (`false`: TS and JSON Schema only, e.g. frames the Rust runtime builds by hand).
 */
import { s } from '#openapi'

const nonNeg = () => s.integer().min(0)
/** Millisecond / byte / count values. */
const u64 = () => nonNeg().max(Number.MAX_SAFE_INTEGER)
const u32 = () => nonNeg().max(4_294_967_295)

// ---------------------------------------------------------------- options.json (app)

const CorsOptions = s
  .object({
    origins: s
      .array(s.string())
      .describe(
        "Allowed origins, e.g. `['https://app.example.com']`; `['*']` allows any (not with `credentials`).",
      ),
    originsEnv: s
      .string()
      .optional()
      .describe(
        "Name of a variable of the host, e.g. `'APP_ORIGINS'`: when it is set, its origins (separated by commas or spaces) take the place of `origins`.",
      ),
    credentials: s
      .boolean()
      .default(false)
      .describe('Allow cookies and auth headers (`Access-Control-Allow-Credentials`).'),
    methods: s
      .array(s.string())
      .optional()
      .describe(
        'Methods allowed in preflight answers. Default: GET, HEAD, POST, PUT, PATCH, DELETE.',
      ),
    headers: s
      .array(s.string())
      .optional()
      .describe(
        'Request headers allowed in preflight answers. Default: whatever the preflight asks for.',
      ),
    exposeHeaders: s
      .array(s.string())
      .optional()
      .describe('Response headers scripts on the other origin may read.'),
    maxAge: u64()
      .optional()
      .describe('Seconds browsers may cache a preflight answer. Default 600.'),
  })
  .strict()
  .named('CorsOptions')
  .describe('Cross-origin access (CORS) for browsers on other origins. Off unless configured.')

const Driver = s
  .enum(['memory', 'sqlite', 'cloudflare-kv', 'd1', 'r2', 'fs'])
  .named('Driver')
  .describe(
    '`memory` (KV only), `sqlite`, `fs` (files only), or on Workers `cloudflare-kv` (KV and the response cache) / `d1` (database only) / `r2` (files only).',
  )

const DriverOptions = s
  .object({
    driver: Driver,
    path: s
      .string()
      .optional()
      .describe('SQLite file (default `:memory:`), or the folder of the `fs` file store.'),
    binding: s.string().optional().describe('Workers binding name (`cloudflare-kv`, `d1`, `r2`).'),
  })
  .named('DriverOptions')

const DataOptions = s
  .object({
    kv: DriverOptions.optional().describe('Key-value store. Default: in memory.'),
    db: DriverOptions.optional().describe('SQL database. Off unless set.'),
    files: DriverOptions.optional().describe('File store (`ctx.files`). Off unless set.'),
    kvs: s
      .record(DriverOptions)
      .optional()
      .describe('More key-value stores, by name: `ctx.kvs.<name>`.'),
    dbs: s
      .record(DriverOptions)
      .optional()
      .describe('More SQL databases, by name: `ctx.dbs.<name>`.'),
  })
  .named('DataOptions')
  .describe(
    '`ctx.kv`, `ctx.db`, `ctx.files` and the named stores. Drivers of your own are `drivers` in `src/hooks.ts`.',
  )

const Transport = s.enum(['websocket', 'sse', 'webtransport']).named('Transport')

const RealtimeOptions = s
  .object({
    heartbeat: u64().optional().describe('Milliseconds between SSE keep-alive comments.'),
    maxMessageBytes: u64().optional().describe('Largest accepted message, in bytes.'),
    maxQueuedBytes: u64()
      .optional()
      .describe(
        'Bytes one connection may have waiting, each way: frames its client has not read, and messages its handlers have not got to. Above it the connection is closed (the client reconnects); the Rust server reads the next message later instead.',
      ),
    transports: s
      .array(Transport)
      .optional()
      .describe('Transports offered: `websocket`, `sse`, `webtransport` (explicit host stream).'),
  })
  .named('RealtimeOptions')
  .describe('Realtime channels: heartbeat, message size limit, transports.')

const RateLimitKey = s.enum(['ip', 'session', 'global']).named('RateLimitKey')

const RateLimitRule = s
  .object({
    limit: u64().describe('Requests allowed per window.'),
    window: u64().describe('The window, in seconds.'),
    key: RateLimitKey.optional().describe(
      "Who a count is for: `ip` (the client's address, the default), `session` (`ctx.session.id`), or `global` (everyone together).",
    ),
    ipv6Prefix: u64()
      .max(128)
      .optional()
      .describe('How many bits of an IPv6 address are one client. Default 64.'),
  })
  .named('RateLimitRule')
  .describe(
    'A fixed-window limit: past `limit` requests in `window` seconds, a 429 with `RateLimit` and `Retry-After`.',
  )

const SecurityCheck = s
  .object({
    type: s
      .enum(['http', 'apiKey', 'oauth2', 'openIdConnect', 'mutualTLS'])
      .describe('The OpenAPI Security Scheme type.'),
    scheme: s
      .string()
      .optional()
      .describe('`http`: the `Authorization` scheme (`bearer`, `basic`...), any case.'),
    in: s.enum(['header', 'query', 'cookie']).optional().describe('`apiKey`: where the key is.'),
    name: s.string().optional().describe('`apiKey`: the header, query parameter or cookie.'),
  })
  .named('SecurityCheck')
  .describe(
    'A security scheme of `api.security`, as both runtimes check a request for its credential (present, not verified).',
  )

const VersionRule = s
  .object({
    header: s.string().describe('The request header that names the version (`Api-Version`).'),
    prefix: s
      .string()
      .describe("Where versions are, `api.base` included (`''` for the root, `/api`)."),
    segment: s
      .string()
      .describe(
        "The version's folder below `prefix`, `{version}` the header's value (`v{version}`).",
      ),
    default: s.string().optional().describe('The version of a request without the header.'),
  })
  .named('VersionRule')
  .describe(
    "`api.version`: a request whose header names a version is routed to that version's endpoint (`/users` → `/v2/users`) when there is one.",
  )

const ApiOptions = s
  .object({
    security: s
      .record(SecurityCheck)
      .optional()
      .describe('`api.security` by name: what a `route({ security })` checks.'),
    defaultSecurity: s
      .array(s.string())
      .optional()
      .describe('`api.defaultSecurity`: the schemes of every endpoint whose `route()` names none.'),
    securityCheck: s
      .enum(['enforce', 'document'])
      .optional()
      .describe(
        '`api.securityCheck`: `enforce` answers 401 to a request without the credential; `document` only documents the schemes. Default `API_SECURITY_CHECK`.',
      ),
    version: VersionRule.optional(),
  })
  .named('ApiOptions')
  .describe('What the runtimes enforce of `api`: security schemes and versions (RFC 0019).')

// ---------------------------------------------------------------- route rules (RFC 0019 §7)

const NamedRateLimit = s
  .object({
    name: s
      .string()
      .describe(
        'What the count is kept under: where the limit was set (`/api/**`, `admin/+layout`, `users/+server POST`).',
      ),
    rule: RateLimitRule,
  })
  .named('NamedRateLimit')
  .describe("A route rule's rate limit, with the name its count is kept under.")

const RuleHeaders = s
  .object({
    set: s.record(s.string()).default({}).describe('Headers to set, by name.'),
    remove: s.array(s.string()).default([]).describe('Headers to remove, by name.'),
  })
  .named('RuleHeaders')
  .describe(
    "The `headers` of a route's rules (its layouts', its own, its method's), merged by name.",
  )

const RuleRevalidate = s
  .object({
    after: s.number().min(0).optional().describe('Seconds a copy is fresh.'),
    every: s.number().min(0).optional().describe('Seconds between timed refreshes.'),
    stale: s
      .union([s.number().min(0), s.literal(false)])
      .optional()
      .describe(
        'Seconds past fresh a stale copy may be served; `false`: never. Default `app.revalidate.stale`.',
      ),
    tags: s.array(s.string()).default([]).describe('Names `revalidateTag()` drops the copies by.'),
    query: s
      .array(s.string())
      .optional()
      .describe('The query parameters that make a copy of their own. Default: all of them.'),
  })
  .named('RuleRevalidate')
  .describe('`revalidate` as an object (`60` is `{ after: 60 }`).')

/** A plugin's value in `rules` (RFC 0031): checked by the plugin's own schema, so Rust keeps it as JSON. */
const PluginRule = s
  .json<unknown>({ 'x-rust': 'serde_json::Value' })
  .named('PluginRule')
  .describe("A plugin's key in `rules`: any JSON value its schema takes, or `null`.")

const RouteRules = s
  .object({
    cache: s
      .string()
      .optional()
      .describe('`Cache-Control` of the answer when the handler sets none.'),
    rateLimit: NamedRateLimit.optional(),
    headers: RuleHeaders.optional(),
    cors: s
      .union([CorsOptions, s.literal(false)])
      .optional()
      .describe('Cross-origin access for this path or route, in place of `backend.cors`.'),
    bodyLimit: u64().optional().describe('Largest request body, in bytes (413 above).'),
    timeout: u64().optional().describe('Milliseconds the route may take to answer (504 past it).'),
    revalidate: RuleRevalidate.optional(),
    prerender: s.boolean().optional().describe('Rendered once, at build time.'),
    plugins: s
      .record(PluginRule)
      .default({})
      .describe(
        "The plugins' keys (RFC 0031), by plugin name: each one's value as written, `null` where it is turned off.",
      ),
    off: s
      .array(s.string())
      .default([])
      .describe('The keys set to `null`: they turn off what a less specific level set.'),
    from: s
      .record(s.string())
      .default({})
      .describe('Where each key came from: a config path, a layout, a route, a method.'),
  })
  .named('RouteRules')
  .describe(
    'Route rules (RFC 0019 §7), resolved: one level, or several merged with the most specific winning per key.',
  )

const RulesByPath = s
  .object({
    path: s
      .string()
      .describe('The path pattern, as `headers` takes it (`/api`, `/api/**`, `/docs/*`).'),
    rules: RouteRules,
  })
  .named('RulesByPath')
  .describe('`rules` from the config: the rules of the paths a pattern matches, in order.')

const RouteRuleSet = s
  .object({
    page: RouteRules.optional().describe("The page's: its layouts', then its own."),
    action: RouteRules.optional().describe(
      "A POST to the page (its `action`): the page's, then the action's `route({ rules })`.",
    ),
    methods: s
      .record(RouteRules)
      .default({})
      .describe("The endpoint's, by method: its layouts', the endpoint's, then the method's."),
  })
  .named('RouteRuleSet')
  .describe(
    "A route's rules as the build resolved them (layouts outside in, the route, the method): the config's path rules go under them per request.",
  )

const CdnHost = s.enum(['cloudflare', 'vercel', 'netlify']).named('CdnHost')

const CdnOptions = s
  .object({
    host: CdnHost.describe(
      'Whose purge API `revalidateTag()` calls, and whose tag header the answers carry.',
    ),
    tagHeader: s
      .string()
      .optional()
      .describe(
        'The response header that tags cached answers. Default per host: `Cache-Tag`, `Vercel-Cache-Tag`, `Netlify-Cache-Tag`.',
      ),
    env: s
      .object({
        token: s.string().optional().describe('The API token.'),
        zone: s.string().optional().describe('Cloudflare: the zone id.'),
        project: s.string().optional().describe('Vercel: the project id or name.'),
        team: s.string().optional().describe('Vercel: the team id.'),
        site: s.string().optional().describe('Netlify: the site id.'),
      })
      .default({})
      .describe(
        'The names of the environment variables that hold the credentials, in place of the defaults.',
      ),
  })
  .named('CdnOptions')
  .describe(
    "Purging the CDN by tag: `revalidateTag()` also drops the host CDN's copies. A failed purge is logged, never thrown.",
  )

const FetchOptions = s
  .object({
    timeoutMs: u64()
      .optional()
      .describe(
        'Milliseconds a whole call may take, redirects and reading the body included. Default 10 000.',
      ),
    responseBytes: u64()
      .optional()
      .describe('Bytes `text()` and `json()` read into memory. Default 5 MiB.'),
    redirects: u32().optional().describe('Redirects one call follows. Default 5.'),
    connectionsPerHost: u32()
      .min(1)
      .optional()
      .describe('Calls to one origin at a time; further calls wait. Default 64.'),
    idlePerHost: u32()
      .optional()
      .describe('Idle connections to one origin kept for reuse. Default 16.'),
    idleMs: u64().optional().describe('Milliseconds an idle connection is kept. Default 90 000.'),
    allow: s
      .array(s.string())
      .optional()
      .describe(
        'Hosts calls may reach (`api.example.com`, `localhost:8080`, `*.example.com`), on every redirect too. Any host when unset.',
      ),
  })
  .named('FetchOptions')
  .describe('`server.fetch`: the limits of `fetch` in server code (RFC 0025).')

const SessionOptions = s
  .object({
    cookie: s
      .string()
      .optional()
      .describe(
        "The session cookie's name. Default `__Host-fyrqo-session` (without `__Host-` in `fyrqo dev`).",
      ),
    maxAge: u64()
      .optional()
      .describe('Seconds a session lasts from when it starts (absolute timeout). Default 86 400.'),
    idle: u64()
      .optional()
      .describe(
        'Seconds without a request after which a session ends (idle timeout). Default 1 800.',
      ),
    secretEnv: s
      .string()
      .optional()
      .describe(
        'The environment variable (or platform binding) holding the session keys, comma-separated: the first encrypts, any decrypts, so keys rotate. 32+ characters each. Default `SESSION_SECRET`.',
      ),
    store: s
      .enum(['cookie', 'kv'])
      .optional()
      .describe(
        "Where the data is: `cookie` (default), encrypted in the cookie; `kv`, in `ctx.kv` under the session's id, with only the id in the cookie, so a session can be ended on the server and hold more than a cookie can. An app's own `SessionStore` is given where the handler is made, in place of this.",
      ),
  })
  .named('SessionOptions')
  .describe('`ctx.session`: data kept for a visitor in an encrypted, signed cookie (AES-256-GCM).')

const IslandOptions = s
  .object({
    lifecycle: s
      .boolean()
      .optional()
      .describe(
        'Expose `data-fyrqo-state` and bubbling `fyrqo:island-state` events on each island host. Read by the build.',
      ),
    propsWarn: u64()
      .optional()
      .describe(
        "Bytes of an island's props, as JSON, past which the dev server warns: they are in the HTML of every page that renders the island. `0`: never. Default 16 384.",
      ),
    visibleMargin: s
      .string()
      .optional()
      .describe(
        'How far outside the viewport a `client:visible` island starts loading: an IntersectionObserver `rootMargin` (`200px`, `50%`). Read by the build, which writes it into the island loader.',
      ),
    idleTimeout: u64()
      .optional()
      .describe(
        'Milliseconds an island waiting for an idle browser waits at most. Read by the build.',
      ),
    idleFallback: u64()
      .optional()
      .describe(
        'Milliseconds before an idle island starts in a browser without `requestIdleCallback`. Read by the build.',
      ),
    preload: s
      .boolean()
      .optional()
      .describe('A `modulepreload` in `<head>` for each `client:load` island. Default `true`.'),
    sharedPreloadBytes: u64()
      .optional()
      .describe(
        'Extra raw bytes per document to preload shared static imports of load-time islands and the active router. Requires `preload`. Disabled by default.',
      ),
  })
  .named('IslandOptions')
  .describe('Island loading, lifecycle reporting and development warnings.')

const CacheStoreOptions = s
  .object({
    driver: Driver,
    binding: s.string().optional().describe('Workers KV binding name (`cloudflare-kv`).'),
    prefix: s
      .string()
      .optional()
      .describe(
        'Key prefix of the cached responses in a shared store (`cloudflare-kv`). Default `cache:`. Two apps that share one namespace need a prefix each.',
      ),
  })
  .named('CacheStoreOptions')
  .describe('Where the responses of routes with `revalidate` are cached.')

const CacheOptions = s
  .object({
    store: CacheStoreOptions.optional().describe(
      'Where cached responses live: `memory` (default, per instance) or `cloudflare-kv` (shared, on Workers).',
    ),
    maxEntries: u64()
      .optional()
      .describe('Responses kept by the default in-memory cache. Default 500.'),
    maxHosts: u64()
      .optional()
      .describe(
        'Hosts `revalidatePath` remembers for a custom cache store without `keys()` (TS runtime); the oldest is forgotten first. Default 256.',
      ),
  })
  .strict()
  .named('CacheOptions')
  .describe('The response cache of routes with `revalidate`.')

const RevalidateDefaults = s
  .object({
    stale: s
      .union([u64(), s.literal(false)])
      .optional()
      .describe(
        "Seconds past `after` a stale copy may still be served while a fresh one renders, for routes that don't set `stale`; `false`: never serve a stale copy. Default 86 400.",
      ),
  })
  .strict()
  .named('RevalidateDefaults')
  .describe("Defaults for the routes' `export const revalidate`.")

const Builtin = s
  .object({
    path: s.string().describe('URL path it is served at.'),
    type: s.string().describe('`content-type`.'),
    body: s.string(),
  })
  .named('Builtin')
  .describe('A fixed document served at a path (the OpenAPI document, the API reference page).')

const Prerender = s.enum(['conservative', 'moderate', 'eager']).named('Prerender')

const ClientNavigation = s
  .object({
    mode: s.literal('client'),
    prefetch: s
      .enum(['hover', 'viewport', 'none'])
      .optional()
      .describe(
        'Fetch pages ahead of time: on `hover` (and focus/touch, default), in the `viewport`, or `none`.',
      ),
    viewTransition: s
      .boolean()
      .optional()
      .describe('Animate page swaps with View Transitions. Default `true`.'),
    showAfter: u64()
      .optional()
      .describe(
        'Milliseconds before `<html data-nav>` is set, so quick navigations never flash a loader. Default 120.',
      ),
    loadingAfter: u64()
      .optional()
      .describe(
        'Milliseconds before a `+loading` page takes the place of the page on screen. Default 500.',
      ),
    prefetchMaxEntries: u64()
      .optional()
      .describe('Maximum prefetched pages, including in-flight requests. Zero disables prefetch.'),
    prefetchMaxBytes: u64()
      .optional()
      .describe('Maximum retained prefetched HTML in bytes. Zero disables prefetch.'),
    prefetchTtl: u64()
      .optional()
      .describe('Milliseconds a prefetched page stays fresh. Default 30 000.'),
    fetchTimeout: u64()
      .optional()
      .describe(
        'Milliseconds without response headers or an HTML chunk before a navigation times out. Zero disables the deadline.',
      ),
    cssTimeout: u64()
      .optional()
      .describe(
        "Milliseconds to wait for the next page's new stylesheets (`css.split`) before swapping anyway. Default 3000.",
      ),
  })
  .named('ClientNavigation')

const PathRule = s
  .object({
    path: s
      .string()
      .describe(
        'A base path: `/api` is `/api` and every path under it (whole segments). `/` and `/*` are every path; elsewhere `*` is one segment.',
      ),
    exact: s.boolean().default(false).describe('`true`: `path` alone, not the paths under it.'),
  })
  .named('PathRule')

const RouteLists = s
  .object({
    include: s
      .array(PathRule)
      .optional()
      .describe('Only the routes under these paths are served. None: every route.'),
    exclude: s
      .array(PathRule)
      .optional()
      .describe('The routes under these paths are not served, after `include`.'),
  })
  .named('RouteLists')
  .describe(
    'Which routes this build serves (`backend.routes`); a route left out is not built and answers 404. `FYRQO_ROUTES_INCLUDE` / `FYRQO_ROUTES_EXCLUDE` (comma-separated paths) narrow it at deploy time.',
  )

const HeaderRule = s
  .object({
    path: s
      .string()
      .describe(
        'A base path: `/docs` is `/docs` and every path under it (whole segments). `/` and `/*` are every path; elsewhere `*` is one segment.',
      ),
    set: s.record(s.string()).default({}).describe('Headers to set, by name.'),
    remove: s.array(s.string()).default([]).describe('Headers to remove, by name.'),
  })
  .named('HeaderRule')
  .describe(
    'Headers for the responses whose path matches. Rules apply in order; a later one wins for a header. They fill in headers the response lacks and replace the framework defaults, but not headers the app set itself.',
  )

const ImageSource = s
  .object({
    src: s
      .string()
      .describe('The fallback file at the largest width (the file itself for SVG and GIF).'),
    width: u32().describe('Intrinsic width in pixels, after EXIF orientation.'),
    height: u32().describe('Intrinsic height in pixels, after EXIF orientation.'),
    format: s.enum(['jpeg', 'png', 'webp', 'avif', 'gif', 'svg']).describe('The source format.'),
    files: s
      .record(s.record(s.string()))
      .default({})
      .describe(
        'Encoded files: format → width → URL, modern formats first and the source format last. Empty for SVG and GIF (served as they are).',
      ),
  })
  .named('ImageSource')
  .describe('An image the build measured and encoded: what importing an image gives.')

const ImageOptions = s
  .object({
    widths: s
      .array(u32())
      .describe('Widths the build encodes, and the widths a runtime loader may ask for.'),
    densities: s
      .array(s.number())
      .describe('Pixel densities offered for an image with a display `width` and no `sizes`.'),
    sizes: s.string().describe('`sizes` when an image has neither `sizes` nor `width`.'),
    sizesAuto: s.boolean().describe('Lazy images get `sizes="auto, …"`.'),
    autoPriority: s
      .boolean()
      .describe(
        'The first large image of a document (outside islands and Suspense regions) gets `fetchpriority="high"`.',
      ),
    priorityMinWidth: u32().describe(
      'Display width (CSS px) an image needs to be chosen as the priority image.',
    ),
    loader: s
      .string()
      .describe(
        'How a string `src` gets a srcset: `none`, `vercel`, `netlify`, `cloudflare`, or a URL template with `{src}`, `{w}` and `{q}`.',
      ),
    quality: u32().describe('The quality a runtime loader asks for.'),
    public: s
      .record(ImageSource)
      .default({})
      .describe('Files under `public/` processed at build (`images.public`), by URL path.'),
  })
  .named('ImageOptions')
  .describe('`images`: what `<Image>` needs at render time, in both runtimes.')

const I18nPlural = s
  .object({
    categories: s
      .array(s.string())
      .describe(
        'The plural categories of the language, in CLDR order (`one`, `other`…): what `msgstr[i]` holds.',
      ),
    expr: s
      .string()
      .describe(
        'The gettext `Plural-Forms` expression of `n` (an integer) giving the index into `categories`, derived from `Intl.PluralRules`.',
      ),
  })
  .named('I18nPlural')

const I18nLocale = s
  .object({
    code: s.string().describe('BCP 47 tag, as configured.'),
    name: s.string().describe('Its own name (`Español`, `العربية`), from `Intl.DisplayNames`.'),
    dir: s.enum(['ltr', 'rtl']).describe('Writing direction, for `<html dir>`.'),
    og: s.string().describe('`og:locale` form (`es_ES`).'),
    script: s.string().optional(),
    hreflang: s.string().optional(),
    formatLocale: s.string().optional(),
    pluralLocale: s.string().optional(),
    plural: I18nPlural,
  })
  .named('I18nLocale')

const I18nRouting = s
  .enum(['prefix', 'prefix-except-source', 'domain', 'query', 'none'])
  .named('I18nRouting')

const I18nCookie = s
  .object({
    name: s.string(),
    maxAge: u64().describe('Seconds.'),
  })
  .named('I18nCookie')

/** Compiled catalogs: kept as JSON in Rust (`x-rust`). */
const I18nCatalogs = s
  .json<Record<string, (string | string[] | null)[]>>({
    type: 'object',
    additionalProperties: {
      type: 'array',
      items: { type: ['string', 'array', 'null'], items: { type: 'string' } },
    },
    'x-rust': 'serde_json::Value',
  })
  .named('I18nCatalogs')
  .describe(
    'Locale → message id → its translation (`null`: render the source). A plural is an array of forms, by `plural.categories`.',
  )

const I18nPage = s
  .object({
    path: s.string(),
    locales: s.array(s.string()).optional(),
    index: s.boolean().optional(),
    alternates: s.boolean().optional(),
  })
  .named('I18nPage')

const I18nOptions = s
  .object({
    source: s.string().describe('The language the code is written in.'),
    locales: s.array(I18nLocale).describe('Every locale, the source included, in config order.'),
    routing: I18nRouting,
    domains: s.record(s.string()).default({}).describe('`domain` routing: host → locale.'),
    queryParam: s.string().describe('`query` routing: the parameter naming the locale.'),
    unlocalized: s
      .array(s.string())
      .default([])
      .describe(
        'Path prefixes links never localize: the folders that hold endpoints only (found by the build), and `i18n.unlocalized`.',
      ),
    detect: s
      .array(s.enum(['url', 'cookie', 'header', 'country']))
      .describe('How a request whose URL names no locale is matched, in order.'),
    cookie: s
      .union([I18nCookie, s.literal(false)])
      .describe("The cookie that keeps the reader's choice, or `false` for none."),
    site: s
      .string()
      .optional()
      .describe(
        "Absolute origin for alternate and canonical links (`https://acme.dev`). Default: the request's.",
      ),
    crawlers: s
      .array(s.string())
      .optional()
      .describe(
        'User agents never redirected by `Accept-Language`: lowercase substrings. Default: the common search and link-preview bots.',
      ),
    redirectStatus: u32()
      .optional()
      .describe('Status of the redirect to the detected locale. Default 302.'),
    aliases: s.record(s.string()).optional(),
    countries: s.record(s.string()).optional(),
    neutralPaths: s
      .array(s.string())
      .optional()
      .describe('Unprefixed paths eligible for detection with prefix-except-source routing.'),
    persistCountry: s
      .boolean()
      .optional()
      .describe('Save a country match on eligible page visits.'),
    scripts: s.record(s.string()).optional(),
    crossScript: s.boolean().optional(),
    pages: s.array(I18nPage).optional(),
    pathTranslations: s
      .record(s.record(s.string()))
      .optional()
      .describe(
        'Locale to neutral route pattern to translated pattern. Parameters keep their original names and positions.',
      ),
    catalogs: I18nCatalogs,
    head: s
      .record(u32())
      .default({})
      .describe('`head` strings (title, description, meta content) → message id.'),
    texts: s
      .record(u32())
      .optional()
      .describe('Texts of the documents in `i18n.content`, by message key → message id.'),
    script: s
      .string()
      .optional()
      .describe(
        "`query` and `none` routing: body of the head script of prerendered pages that opens the reader's locale's file.",
      ),
  })
  .named('I18nOptions')
  .describe('`i18n`: what both runtimes need to resolve the locale and render messages (RFC 0007).')

const Preference = s
  .object({
    name: s.string().describe('Its key in the cookie.'),
    values: s.array(s.string()).describe('The allowed values.'),
    default: s.string(),
    attribute: s.string().describe('Set on `<html>` (`data-text-size` for `textSize`).'),
  })
  .named('Preference')
  .describe('A reader preference declared with `preference()` from `fyrqo/store`.')

const PreferencesOptions = s
  .object({
    cookie: s.string().describe('The one cookie all preferences are kept in.'),
    maxAge: u64().describe('Seconds the cookie is kept.'),
    declared: s
      .array(Preference)
      .default([])
      .describe('Every declared preference, in declaration order.'),
    script: s
      .string()
      .describe(
        'Body of the head script of prerendered pages that sets the attributes before the first paint.',
      ),
  })
  .named('PreferencesOptions')
  .describe(
    'Reader preferences: rendered into `<html>` on the server, set before paint on prerendered pages.',
  )

const ScriptReason = s
  .enum([
    'loader',
    'island',
    'router',
    'before-paint',
    'preference',
    'locale',
    'import-map',
    'speculation-rules',
    'streaming',
    'head',
    'app',
  ])
  .named('ScriptReason')
  .describe(
    "Why a script is on a page: what Fyrqo wrote it for, or `app` (the app's `security.scripts`).",
  )

const InventoryScript = s
  .object({
    hash: s
      .string()
      .optional()
      .describe(
        "`sha256-…` of an inline script's text, as a CSP lists it; `sha384-…` of a file the build wrote, as `integrity` checks it. None for another site's file.",
      ),
    src: s
      .string()
      .optional()
      .describe(
        "A file: the URL a page loads it from (`<script src>`, an island's module, a chunk they import).",
      ),
    reason: ScriptReason,
    why: s.string().optional().describe("The app's own reason (`security.scripts`)."),
  })
  .named('InventoryScript')
  .describe('A script a page can run.')

const UnlistedScript = s
  .object({
    script: s.string().describe('The script, as a selector.'),
    why: s.string(),
  })
  .named('UnlistedScript')

const ScriptInventory = s
  .object({
    version: u32().describe('The format: `1`.'),
    build: s
      .string()
      .describe('A hash of the rest: it changes whenever a script or a header does.'),
    reasons: s
      .record(s.string())
      .default({})
      .describe('What each `reason` is, in words: the justification a review asks for.'),
    routes: s
      .record(s.array(InventoryScript))
      .default({})
      .describe(
        'Route id (`/checkout`, `/blog/[slug]`) → every script its pages can run. `*`: every script of the build, for pages no route matched.',
      ),
    headers: s
      .array(HeaderRule)
      .default([])
      .describe(
        'The security headers each path gets (CSP, HSTS, framing, COOP, CORP, `Permissions-Policy`, `Referrer-Policy`, `X-Content-Type-Options`), as rules applied in order. A nonce reads `{fyrqo}`.',
      ),
    unlisted: s
      .array(UnlistedScript)
      .default([])
      .describe('Scripts Fyrqo writes that are not listed, and why (data, not code).'),
  })
  .named('ScriptInventory')
  .describe(
    '`security/scripts.json`: every script each page can run and the security headers it gets (PCI DSS 4.0, requirements 6.4.3 and 11.6.1).',
  )

const SecurityReportOptions = s
  .object({
    url: s.string().optional().describe('Where each report is posted, as JSON.'),
    maxEntries: u64()
      .min(1)
      .optional()
      .describe(
        'Differences one process remembers, each reported once; past it, none new are reported (said once). Default 1000.',
      ),
    inventory: ScriptInventory,
  })
  .named('SecurityReportOptions')
  .describe(
    '`security.report`: responses whose scripts or security headers differ from the inventory are reported, once per route and difference.',
  )

const ReportedScript = s
  .object({
    hash: s
      .string()
      .optional()
      .describe("An inline script's `sha256-…`: its text is not in the inventory."),
    src: s
      .string()
      .optional()
      .describe("A file's URL: not in the route's inventory, or with another `integrity`."),
    integrity: s.string().optional().describe("The tag's `integrity`, if it had one."),
  })
  .named('ReportedScript')

const ReportedHeader = s
  .object({
    name: s.string().describe('In lower case.'),
    expected: s.string().optional().describe('What the inventory says; none: absent.'),
    actual: s.string().optional().describe('What the response had; none: absent.'),
  })
  .named('ReportedHeader')

const SecurityReport = s
  .object({
    build: s.string().describe("The inventory's `build`."),
    route: s.string().describe('The route id; `*` when no route matched.'),
    path: s.string().describe("The request's path."),
    at: s.string().describe('When, as an ISO 8601 time.'),
    scripts: s
      .array(ReportedScript)
      .describe("Scripts in the page that the route's inventory doesn't list."),
    headers: s
      .array(ReportedHeader)
      .describe(
        'Security headers whose value differs from the inventory (a nonce reads `{fyrqo}`).',
      ),
  })
  .named('SecurityReport')
  .describe(
    'A change report: what one response had that the inventory does not list. The same JSON on both runtimes.',
  )

const JobDriver = s
  .enum(['memory', 'database', 'cloudflare-queues'])
  .named('JobDriver')
  .describe(
    "`memory` (default: per process, lost on restart), `database` (a table in `ctx.db`, shared by every instance), or `cloudflare-queues` (the Worker's queue binding).",
  )

const JobsOptions = s
  .object({
    driver: JobDriver.optional().describe('Where queued jobs wait. Default `memory`.'),
    binding: s
      .string()
      .optional()
      .describe(
        '`cloudflare-queues`: the Workers binding of the queue producer. Default `FYRQO_JOBS_QUEUE`.',
      ),
    queue: s
      .string()
      .optional()
      .describe(
        "`cloudflare-queues`: the queue's name, for the generated producer and consumer. Default `<worker name>-jobs`.",
      ),
    poll: u64()
      .optional()
      .describe(
        'Milliseconds between two looks at the `database` queue for due jobs. Default 1000.',
      ),
    maxQueued: u64()
      .optional()
      .describe(
        'Jobs the `memory` driver holds; past it, `ctx.jobs.send()` throws. Default 10 000.',
      ),
    maxFailed: u64()
      .optional()
      .describe('Dead letters the `memory` driver keeps, newest first. Default 1000.'),
    maxPayloadBytes: u64()
      .optional()
      .describe('The largest payload, as JSON, in bytes. Default 65 536.'),
  })
  .named('JobsOptions')
  .describe('Background jobs and schedules (`src/jobs/*.ts`): the queue driver and its bounds.')

const TrailingSlash = s
  .enum(['never', 'always', 'ignore'])
  .named('TrailingSlash')
  .describe(
    '`never`: `/about/` gets a 308 to `/about`. `always`: `/about` gets a 308 to `/about/` (files and channels aside). `ignore`: both serve the page, whose canonical link is the URL without the slash.',
  )

const AppOptions = s
  .object({
    lang: s.string().optional().describe('`<html lang>`. Default `en`.'),
    prerender: s
      .union([Prerender, s.literal(false)])
      .optional()
      .describe(
        'Speculation Rules eagerness for same-origin links, or `false` to disable. Default `moderate`.',
      ),
    viewTransitions: s
      .boolean()
      .optional()
      .describe('Cross-document View Transitions. Default `true`.'),
    viewport: s
      .union([s.string(), s.literal(false)])
      .optional()
      .describe(
        '`content` of the `<meta name="viewport">` of every page, or `false` for no tag. Default `width=device-width, initial-scale=1`.',
      ),
    etag: s
      .boolean()
      .optional()
      .describe(
        '`true`: a weak `ETag` on pages and `json()` responses, and a 304 when the request has it. Default `false`.',
      ),
    head: s
      .string()
      .optional()
      .describe('Extra HTML appended to `<head>` on every page (favicon, theme color...).'),
    navigation: s
      .union([s.enum(['document', 'client']), ClientNavigation])
      .optional()
      .describe(
        '`document` (default): every navigation is a normal page load, made instant by prerendering. `client`: links and forms update the page in place, with navigation state for loading UI.',
      ),
    renderTimeout: u64()
      .optional()
      .describe(
        'Milliseconds a page may wait for its data (loaders, `<Await>`, async components). Past it, the page fails with 504, or a streamed region keeps its fallback. Default 10 000.',
      ),
    deferMaxTasks: u64()
      .optional()
      .describe(
        '`ctx.defer` tasks running at once per instance; past it, a response waits for its own deferred work (back-pressure, nothing dropped). `0`: every response waits for its own. Default 1024.',
      ),
    trailingSlash: TrailingSlash.optional().describe('Default `never`.'),
    site: s
      .string()
      .optional()
      .describe('Origin of the site (`https://acme.dev`), for the canonical link of each page.'),
    csrf: s
      .boolean()
      .optional()
      .describe(
        'Refuse form posts from other sites with 403. Default `true`; `false` lets them through (`trustedOrigins` allows some).',
      ),
    trustedOrigins: s
      .array(s.string())
      .default([])
      .describe(
        "Other origins allowed to submit forms here (e.g. `['https://checkout.example.com']`). Form posts from any other site are refused with 403.",
      ),
    revalidate: RevalidateDefaults.optional(),
    cache: CacheOptions.optional(),
    islands: IslandOptions.optional(),
    routes: RouteLists.optional(),
    cors: s
      .union([CorsOptions, s.literal(false)])
      .optional()
      .describe('Cross-origin access for browsers on other origins. Off unless set.'),
    data: DataOptions.optional(),
    builtins: s
      .array(Builtin)
      .default([])
      .describe('Fixed documents served at a path, after hooks (so hooks can guard them).'),
    realtime: RealtimeOptions.optional(),
    invalidSearch: s
      .enum(['defaults', '400'])
      .optional()
      .describe(
        "A query string that fails the route's `search` schema: `defaults` (drop the bad keys, apply their defaults) or `400` (problem response, like `route()`). Default `defaults`.",
      ),
    headers: s
      .array(HeaderRule)
      .optional()
      .describe(
        'Response headers by path: `security` and `headers` from `fyrqo.config.ts`, resolved (the CSP with its hashes). Without it, none: no security header is sent unless the config asks for it.',
      ),
    images: ImageOptions.optional(),
    i18n: I18nOptions.optional(),
    preferences: PreferencesOptions.optional(),
    securityReport: SecurityReportOptions.optional(),
    session: SessionOptions.optional(),
    jobs: JobsOptions.optional(),
    fetch: FetchOptions.optional().describe(
      '`server.fetch` from `fyrqo.config.ts`: what `fetch` in server code may do, on every host.',
    ),
    rateLimit: s
      .record(RateLimitRule)
      .optional()
      .describe(
        "Rate limits by path (`/login`, `/api/*`), counted in `ctx.kv`. A route's `export const rateLimit` adds its own.",
      ),
    api: ApiOptions.optional(),
    rules: s
      .array(RulesByPath)
      .optional()
      .describe(
        '`rules` from `fyrqo.config.ts`, by path in order (their headers are in `headers`): under the rules of the layouts, the route and the method.',
      ),
    cdn: CdnOptions.optional(),
    dev: s.boolean().default(false).describe('Set by `fyrqo dev`.'),
  })
  .named('AppOptions')
  .describe('`options.json`: the app options from `fyrqo.config.ts`, as both runtimes read them.')

// ---------------------------------------------------------------- manifest.json

const Css = s
  .union([
    s
      .object({ inline: s.string() })
      .describe('Small stylesheets are inlined (saves a round trip).'),
    s.object({ href: s.string() }).describe('Larger ones are linked.'),
  ])
  .named('Css')

const RouteCss = s
  .object({
    css: Css,
    layouts: s
      .array(Css)
      .default([])
      .describe('Layout sheets in cascade order, after the shared sheet and before `css`.'),
    fonts: s
      .array(s.string())
      .default([])
      .describe("Font files these sheets add to preload, after the shared sheet's."),
  })
  .named('RouteCss')
  .describe("A route's stylesheets (`css.split`), after the shared one.")

const ClientManifest = s
  .object({
    islands: s.record(s.string()).describe('Island module id → client chunk URL.'),
    css: Css.optional().describe(
      "The stylesheet every page links: the whole app's, or with `css.split` the shared one.",
    ),
    routeCss: s
      .record(RouteCss)
      .default({})
      .describe(
        'With `css.split`: route pattern → its own stylesheet. A route without one has only the shared sheet.',
      ),
    loader: s.string().describe('Minified island loader, inlined on pages that use islands.'),
    fonts: s
      .array(s.string())
      .default([])
      .describe('Font files to preload (the basic-Latin subsets of the fonts in the stylesheet).'),
    router: s.string().optional().describe('Client router chunk, when `navigation` is `client`.'),
    sharedImports: s
      .record(s.record(u64()))
      .optional()
      .describe(
        'When `sharedPreloadBytes` is enabled, entry URL → shared static JavaScript URL → raw bytes. Only roots rendered in this document count.',
      ),
    build: s
      .string()
      .optional()
      .describe('Changes whenever client code changes; the router reloads fully across builds.'),
    cacheId: s
      .string()
      .optional()
      .describe(
        "What the keys of the response cache start with. Changes whenever anything of the build does, so no build answers with another's copies.",
      ),
    loading: s
      .string()
      .optional()
      .describe(
        'Prerendered `+loading` pages for the router: `[{ test, html }]`, deepest first (JSON); `test` is the regex of the paths a page is for.',
      ),
    i18n: s
      .record(s.record(s.string()))
      .default({})
      .describe(
        "Island module id → locale → the island's catalog chunk (only islands with text, only locales that translate it).",
      ),
    integrity: s
      .record(s.string())
      .default({})
      .describe(
        '`security.sri`: URL → `sha384-…` of every script and stylesheet the build wrote, for `integrity` attributes.',
      ),
    importMap: s
      .string()
      .optional()
      .describe(
        "`security.sri`: the import map with every script's integrity, so modules loaded by `import()` are checked too.",
      ),
    beforePaint: s
      .array(s.string())
      .default([])
      .describe(
        "`app.beforePaint`: each module's minified script, in order, written into every page's `<head>` after Fyrqo's own preference and locale scripts.",
      ),
  })
  .named('ClientManifest')
  .describe('`manifest.json`: what the client build produced.')

// ---------------------------------------------------------------- serve.json (server)

const Env = (of: ReturnType<typeof s.boolean>) =>
  s.union([of, s.object({ dev: of.optional(), preview: of.optional(), production: of.optional() })])

const StaticOptions = s
  .object({
    dir: s
      .string()
      .optional()
      .describe(
        'Directory to serve files from. Static serving is off without one; `serve.json` leaves it to the host, which adds `client/` next to the server.',
      ),
    immutablePrefix: s
      .string()
      .optional()
      .describe(
        "URL prefix of hashed, never-changing assets. Default `/_fyrqo/`; the build writes the app's `assetsPrefix` here when it is another.",
      ),
    immutableCacheControl: s
      .string()
      .optional()
      .describe('`cache-control` for hashed assets. Default one year, `immutable`.'),
    cacheControl: s
      .string()
      .optional()
      .describe(
        '`cache-control` for every other file. Default `public, max-age=0, must-revalidate`.',
      ),
    htmlExtension: s
      .boolean()
      .optional()
      .describe('Serve `/about` from `about.html` (prerendered pages). Default `true`.'),
    index: s
      .union([s.string(), s.literal(false)])
      .optional()
      .describe('File served for `/`. Default `index.html`; `false` to disable.'),
    ranges: s
      .boolean()
      .optional()
      .describe('Answer `Range` requests with 206 partial content. Default `true`.'),
    etag: s
      .boolean()
      .optional()
      .describe(
        '`true`: an `ETag` from the size and date of each file, and a 304 when the request has it. Default `false`.',
      ),
    lastModified: s
      .boolean()
      .optional()
      .describe('`Last-Modified` on each file, and a 304 for `If-Modified-Since`. Default `true`.'),
    dotfiles: s
      .boolean()
      .optional()
      .describe('Serve files whose name starts with a dot. Default `false`.'),
    types: s
      .record(s.string())
      .default({})
      .describe(
        "Extra or overriding media types by extension, e.g. `{ '.glb': 'model/gltf-binary' }`.",
      ),
    headers: s
      .array(HeaderRule)
      .optional()
      .describe(
        'Response headers for files, by path (the same rules as `AppOptions.headers`). Without it, none.',
      ),
    trailingSlash: TrailingSlash.optional().describe(
      "Written by the build from `app.trailingSlash`: prerendered pages follow the app's rule. Default `never`.",
    ),
    endpoints: s
      .record(s.record(s.string()))
      .optional()
      .describe(
        'Written by the build: the prerendered endpoints by the path of their file (`/api/plans`), with the headers their answer had. The file is sent with them, and the route lists count for it.',
      ),
  })
  .named('StaticOptions')

const Levels = s
  .object({
    dynamic: u32().optional().describe('For dynamic responses.'),
    static: u32().optional().describe('For hashed assets (compressed once, then cached).'),
  })
  .named('Levels')

const Encoding = s.enum(['br', 'gzip']).named('Encoding')

const CompressionOptions = s
  .object({
    enabled: s
      .boolean()
      .optional()
      .describe('Default `true`: giving the object turns compression on.'),
    encodings: s
      .array(Encoding)
      .optional()
      .describe("In order of preference. Default `['br', 'gzip']`."),
    minBytes: u64()
      .optional()
      .describe('Bodies under this many bytes are sent as they are. Default 512.'),
    types: s
      .string()
      .optional()
      .describe('Media types worth compressing: a regular expression source.'),
    brotliQuality: Levels.optional().describe('Brotli quality. Defaults 5 and 11.'),
    gzipLevel: Levels.optional().describe('Gzip level. Defaults 6 and 9.'),
    cacheEntries: u64()
      .optional()
      .describe('Hashed assets kept compressed in memory. Default 1000.'),
  })
  .named('CompressionOptions')

const LimitOptions = s
  .object({
    bodyBytes: u64()
      .optional()
      .describe('Largest request body in bytes; larger ones get 413. Default 10 MiB.'),
    headersTimeout: u64()
      .optional()
      .describe('Milliseconds to receive the request headers. Default 30 000.'),
    requestTimeout: u64()
      .optional()
      .describe('Milliseconds to receive the whole request. Default 60 000.'),
    keepAliveTimeout: u64()
      .optional()
      .describe(
        'Seconds an idle keep-alive connection stays open. Default 5, or 75 where `connections` holds.',
      ),
    unreadBytes: u64()
      .optional()
      .describe(
        'Bytes one HTTP/2 or HTTP/3 connection may send before the app has read them. Default 8 MiB.',
      ),
    requests: u64()
      .optional()
      .describe('Requests that run at once; more wait in `queue`. Default 0, no limit.'),
    connections: u64()
      .optional()
      .describe(
        'Connections open at once on Node and the Rust server; one more closes the longest idle one. Default 0, no limit.',
      ),
  })
  .named('LimitOptions')

const ShutdownOptions = s
  .object({
    signals: s
      .union([s.array(s.string()), s.literal(false)])
      .optional()
      .describe("Signals that stop the server. Default `['SIGTERM', 'SIGINT']`; `false` for none."),
    timeout: u64()
      .optional()
      .describe(
        'Milliseconds a stop takes at most. Requests and jobs have all but the last second of it. Default 10 000.',
      ),
  })
  .named('ShutdownOptions')
  .describe('Graceful shutdown on signals: stop accepting, finish in-flight requests, exit.')

const ClientCert = s
  .enum(['require', 'request'])
  .named('ClientCert')
  .describe(
    "Mutual TLS: `'require'` refuses a handshake without a certificate `clientCa` signed; `'request'` asks for one and lets the request through without it.",
  )

const TlsOptions = s
  .object({
    cert: s
      .string()
      .optional()
      .describe(
        'The certificate chain: a PEM file (path), or the PEM itself. With neither `cert` nor `key`, a self-signed certificate is made and kept in `.fyrqo/tls/`.',
      ),
    key: s.string().optional().describe('Its private key: a PEM file (path), or the PEM itself.'),
    http3: s
      .boolean()
      .optional()
      .describe(
        'HTTP/3 (QUIC, UDP) on the same port, advertised with `Alt-Svc`. Opt in on Rust or Bun TCP listeners. Other hosts report unsupported settings at startup.',
      ),
    altSvcMaxAge: u64()
      .optional()
      .describe(
        'Seconds `Alt-Svc` tells browsers HTTP/3 stays available on this port (`ma=`). Default 86 400, a day. Configurable on Rust. Bun sets its own value.',
      ),
    reload: u64()
      .optional()
      .describe(
        'Seconds between checks of the files: a renewed certificate is used without a restart. Default 60; `0`: never.',
      ),
    clientCa: s
      .string()
      .optional()
      .describe(
        'Mutual TLS: the CA certificates client certificates must be signed by (a PEM file, or the PEM). The verified certificate is `ctx.tls.peer`. Off unless set.',
      ),
    clientCert: ClientCert.optional().describe(
      "With `clientCa`: `'require'` (default) or `'request'`.",
    ),
    selfSignedDays: s
      .integer()
      .min(1)
      .max(3650)
      .optional()
      .describe(
        'Days a self-signed certificate is valid; a new one is made at start once it expires. Default 90.',
      ),
  })
  .named('TlsOptions')
  .describe(
    'HTTPS: TLS 1.2 and 1.3, HTTP/2 or HTTP/1.1 chosen per connection (ALPN). `FYRQO_TLS_CERT` / `FYRQO_TLS_KEY` set it at deploy time.',
  )

const AdminOptions = s
  .object({
    port: nonNeg().max(65535).describe('Port of the admin listener. `0` picks a free port.'),
    host: s.string().optional().describe('Its interface. Default `0.0.0.0`, as the public port.'),
  })
  .named('AdminOptions')
  .describe(
    'A second, plain-HTTP listener for health, readiness, metrics and profiles: set, they are served there only, never on the public addresses.',
  )

const TlsPeer = s
  .object({
    subject: s
      .string()
      .describe("The certificate's subject, as RFC 4514 writes it (`CN=client,O=Acme`)."),
    sans: s
      .array(s.string())
      .describe('Its subject alternative names: `DNS:…`, `IP:…`, `email:…`, `URI:…`.'),
    fingerprint256: s
      .string()
      .describe('SHA-256 of the certificate (DER), as uppercase hex pairs joined by `:`.'),
    notAfter: s.string().describe('When it expires, as an ISO 8601 date (`2027-01-31T12:00:00Z`).'),
  })
  .named('TlsPeer')
  .describe(
    '`ctx.tls.peer`: the client certificate of a mutual-TLS connection, verified against `server.tls.clientCa`. The same on both runtimes.',
  )

const JobsMode = s.enum(['on', 'off', 'only']).named('JobsMode')

const ForwardedHeaders = s.enum(['x-forwarded', 'forwarded']).named('ForwardedHeaders')
const ServeOptions = s
  .object({
    port: nonNeg()
      .max(65535)
      .optional()
      .describe('Port. Default: `--port`, then `$PORT`, then 3000. `0` picks a free port.'),
    host: s
      .string()
      .optional()
      .describe('Interface. Default: `--host`, then `$HOST`, then `0.0.0.0`.'),
    workers: s
      .union([s.literal('auto'), s.integer().min(1).max(4096)])
      .optional()
      .describe(
        "How many run requests in parallel: worker threads on Rust, processes sharing the port on TypeScript. `'auto'`: every core the process may use. Default: `--workers`, then `$FYRQO_WORKERS`, then `'auto'`.",
      ),
    reserve: s
      .number()
      .min(0)
      .max(0.9)
      .optional()
      .describe(
        'The part of the CPU and of the memory that stays free for what already runs: above `1 - reserve`, new requests wait in the queue. `0` turns it off. Default 0.1.',
      ),
    queue: u64()
      .optional()
      .describe(
        'Requests that may wait while the server is at its limit; past it, `503` with `Retry-After` (`retryAfter`). Default 1024, and as many as have their turn within `queueTime`.',
      ),
    queueTime: u64()
      .min(1)
      .optional()
      .describe(
        'Milliseconds that a request waits in the queue at most; then the same `503`. Default 5000.',
      ),
    reserveInterval: u64()
      .min(1)
      .optional()
      .describe(
        'Milliseconds between two looks at the CPU and the memory, for `reserve`. Default 1000.',
      ),
    aside: s
      .boolean()
      .optional()
      .describe(
        'Bun, Node and Deno with several workers: a route that calculates for long is answered by processes beside the workers, so that the other requests of its worker do not wait. Rust: the same for the JavaScript beside the server. Default true.',
      ),
    retryAfter: u64()
      .optional()
      .describe('`Retry-After` seconds of the `503` a full `queue` answers. Default 1.'),
    restartDelay: u64()
      .optional()
      .describe(
        'Milliseconds before a TypeScript worker process (or Deno thread) that died is started again, and before an `init` that failed is tried again; each further pause is twice as long, up to 30 seconds. Default 1000.',
      ),
    perProcess: s
      .array(s.string())
      .optional()
      .describe(
        "Written by the build: what the app keeps in one process's memory, such as `kv`, `rateLimit`, `idempotency` or `sessions`. The TypeScript server says so when it starts more than one worker.",
      ),
    static: StaticOptions.optional().describe('Static files, served before the app.'),
    compression: s
      .union([CompressionOptions, s.boolean()])
      .optional()
      .describe('Compression of text responses: `true` or settings turn it on. Off by default.'),
    limits: LimitOptions.default({}),
    fetch: FetchOptions.optional().describe(
      "`fetch` in server code: the limits (the app's `options.json` has them too) and the connection pool.",
    ),
    forwardedHeaders: ForwardedHeaders.optional().describe(
      'Header family written by the trusted proxy.',
    ),
    forwardedHost: s
      .boolean()
      .optional()
      .describe(
        "Take the site's host from `X-Forwarded-Host`, not from `Host`: for a proxy that changes `Host` and writes this header itself. A visitor can send it through any other. Off by default.",
      ),
    trustProxy: s
      .union([s.boolean(), nonNeg()])
      .optional()
      .describe(
        "Trust the `X-Forwarded-*` (or `Forwarded`) headers of the proxies in front: their number. The visitor's address is the entry that the first of them wrote. `true` takes the first entry of all, which a visitor can write unless the proxy replaces the header. Off by default.",
      ),
    requestId: s
      .union([s.boolean(), s.object({ header: s.string().optional() })])
      .optional()
      .describe(
        'Give every request an id (reused from a trusted proxy) and echo it in a response header. Off by default.',
      ),
    health: s
      .union([
        Env(s.boolean()),
        s.object({
          path: s.string().optional(),
          readyPath: s.string().optional(),
          timeout: u64().optional(),
        }),
      ])
      .optional()
      .describe(
        'Liveness and readiness endpoints: health is 200 while serving and 503 while draining; ready is 503 until `init` in `src/hooks.ts` has finished, and while its `ready` fails or takes longer than `timeout` ms. Off by default.',
      ),
    metrics: s
      .union([
        Env(s.boolean()),
        s.object({ path: s.string().optional(), buckets: s.array(s.number()).optional() }),
      ])
      .optional()
      .describe(
        'Prometheus metrics: request counts by method and status, a duration histogram, requests in flight, ISR states and the background jobs. Off by default.',
      ),
    profile: s
      .union([
        Env(s.boolean()),
        s.object({
          path: s.string().optional(),
          heap: s.boolean().optional(),
          cpu: s.boolean().optional(),
          cpuMaxSeconds: u64()
            .min(1)
            .optional()
            .describe(
              'The longest CPU profile one request may ask for (`?cpu=<seconds>`). Default 60.',
            ),
          slow: nonNeg().optional(),
        }),
      ])
      .optional()
      .describe(
        'Memory readings of the running server at an endpoint, heap and CPU profiles on request (`?heap`, `?cpu=<seconds>`), `Server-Timing` for requests with the profile token, and with `slow`, a log line for each request slower than that many milliseconds. Off by default.',
      ),
    telemetry: s
      .union([
        Env(s.boolean()),
        s.object({
          endpoint: s.string().optional(),
          serviceName: s.string().optional(),
          headers: s.record(s.string()).optional(),
          interval: nonNeg().optional(),
          batch: u64()
            .min(1)
            .optional()
            .describe('Spans per request to the collector. Default 512.'),
          queue: u64()
            .min(1)
            .optional()
            .describe(
              'Spans held while the collector is slow or away; past it the oldest go. Default 2048.',
            ),
          stopTimeout: u64()
            .optional()
            .describe('Milliseconds a stop waits at most for the last send. Default 2000.'),
          sample: s.number().min(0).max(1).optional(),
        }),
      ])
      .optional()
      .describe(
        'OpenTelemetry: a server span per request (W3C `traceparent` continued or started) and the metrics, sent as OTLP/HTTP JSON to a collector. Off by default.',
      ),
    logs: s
      .union([
        Env(s.boolean()),
        s.object({
          format: s.enum(['json', 'text']).optional(),
          redact: s.array(s.string()).optional(),
        }),
      ])
      .optional()
      .describe('Access logs. Off by default.'),
    shutdown: ShutdownOptions.default({}),
    tls: s
      .union([TlsOptions, s.boolean()])
      .optional()
      .describe(
        'HTTPS, off unless set. `true`, or options without `cert` and `key`: a self-signed certificate (clients will not trust it). Unset, `FYRQO_TLS_CERT` and `FYRQO_TLS_KEY` (both) turn it on; `false` keeps plain HTTP whatever they say.',
      ),
    listen: s
      .array(s.string())
      .optional()
      .describe(
        "Addresses to listen on, each opened: `'0.0.0.0:3000'`, `'[::]:3000'`, `'unix:/run/app.sock'`. Set, it replaces `port` and `host`; `--port`, `--host`, `PORT` and `HOST` replace it at deploy time.",
      ),
    admin: AdminOptions.optional(),
    proxyProtocol: s
      .boolean()
      .optional()
      .describe(
        'Every connection starts with a PROXY protocol header (v1 or v2, from a layer-4 load balancer), whose source address is the client address; one without it is refused. Off by default.',
      ),
    env: s
      .record(s.string())
      .default({})
      .describe(
        "Bindings passed to the app as `env` (WinterTC), e.g. `{ FYRQO_ROUTES_INCLUDE: '/api' }`.",
      ),
    jobs: JobsMode.optional().describe(
      'Where jobs run in this server: `on` (default: next to HTTP), `off` (HTTP only), `only` (jobs and schedules, no HTTP). `--jobs` and `FYRQO_JOBS` override it.',
    ),
    requiredEnv: s
      .array(s.string())
      .default([])
      .describe(
        'Environment variables the app cannot run without (`env.server` in `fyrqo.config.ts`, those marked `required`). The server refuses to start while one is unset or empty, and names every one that is.',
      ),
  })
  .named('ServeOptions')
  .describe(
    '`serve.json`: the `server` options, the same keys for `@fyrqo/serve` and `fyrqo-server`.',
  )

// ---------------------------------------------------------------- operations.json, channels.json

/** Passed as-is to the validators, so Rust keeps it as a JSON value (`x-rust`). */
const JsonSchema = s
  .json<Record<string, unknown>>({ type: 'object', 'x-rust': 'serde_json::Value' })
  .named('JsonSchema')
  .describe('A JSON Schema 2020-12 document.')

const Operation = s
  .object({
    params: JsonSchema.optional(),
    query: JsonSchema.optional(),
    body: JsonSchema.optional(),
    bodyOptional: s.boolean().default(false).describe('The body may be missing.'),
    responses: s
      .record(JsonSchema)
      .optional()
      .describe(
        'Status (or `default`) → schema of the response body, when responses are checked (`api.validateResponses`).',
      ),
    security: s
      .array(s.string())
      .optional()
      .describe(
        "The `route()`'s `security`: scheme names of `api.security`, any one of which lets a request through; `[]` for none.",
      ),
    deprecation: s
      .string()
      .optional()
      .describe('The `Deprecation` header its answers carry (RFC 9745, `@` and Unix seconds).'),
    sunset: s
      .string()
      .optional()
      .describe('The `Sunset` header its answers carry (RFC 8594, an HTTP-date).'),
  })
  .named('Operation')
  .describe(
    'The schemas of one `route()`: an entry of `operations.json` (`"GET /api/users/[id]"` → operation).',
  )

const SentSchemas = s
  .object({
    events: s.record(JsonSchema).describe('Event name → schema of what the server sends.'),
    replies: s.record(JsonSchema).describe('RPC name → schema of its output.'),
    eventsOptional: s
      .array(s.string())
      .optional()
      .describe('The events that may be sent without data.'),
    repliesOptional: s
      .array(s.string())
      .optional()
      .describe('The RPCs that may answer with nothing.'),
  })
  .named('SentSchemas')
  .describe('What a channel sends (`ContractSchemas`), for a build that checks it.')

const ContractSchemas = s
  .object({
    client: s.record(JsonSchema).describe('Event name → schema of what clients send.'),
    rpc: s.record(JsonSchema).describe('RPC name → schema of its input.'),
    clientOptional: s
      .array(s.string())
      .optional()
      .describe('The events whose data may be left out.'),
    rpcOptional: s.array(s.string()).optional().describe('The RPCs whose input may be left out.'),
    sent: SentSchemas.optional().describe(
      'Replies and events are compared with these (`api.validateResponses`).',
    ),
  })
  .named('ContractSchemas')
  .describe(
    "A channel's contract as JSON Schemas: an entry of `channels.json` (channel name → contract).",
  )

// ---------------------------------------------------------------- realtime wire protocol

const Issue = s
  .object({
    path: s.string().describe('JSON Pointer to the value, e.g. `/body/tags/0`.'),
    message: s.string(),
  })
  .named('Issue')

const Problem = s
  .object({
    type: s.string(),
    title: s.string(),
    status: nonNeg().max(999),
    detail: s.string().optional(),
    errors: s.array(Issue).optional().describe('Each failing field.'),
    retryAfter: u64()
      .optional()
      .describe('Past a limit of a channel: the seconds until it may be asked again.'),
  })
  .named('Problem')
  .describe('An RFC 9457 problem body (`application/problem+json`).')

const ClientFrame = s
  .union([
    s.object({ t: s.literal('emit'), e: s.string(), d: s.unknown().optional() }),
    s.object({ t: s.literal('rpc'), id: nonNeg(), m: s.string(), d: s.unknown().optional() }),
    s.object({ t: s.literal('ping') }),
  ])
  .named('ClientFrame')
  .describe('Client → server realtime frame (JSON, the same over every transport).')

const ServerFrame = s
  .union([
    s.object({
      t: s.literal('hello'),
      id: s.string(),
      // SSE sessions only: the secret its POSTs carry (`x-fyrqo-channel-token`), and the milliseconds between two
      // signs of life of the stream.
      token: s.string().optional(),
      heartbeat: u64().optional(),
    }),
    s.object({ t: s.literal('emit'), e: s.string(), d: s.unknown() }),
    s.object({ t: s.literal('rpc'), id: nonNeg(), d: s.unknown() }),
    s.object({
      t: s.literal('error'),
      id: nonNeg().optional(),
      problem: Problem,
      // The server ends the connection (`conn.close(error(401))`), and the client does not open it again by itself.
      end: s.boolean().optional(),
    }),
    s.object({ t: s.literal('pong') }),
  ])
  .named('ServerFrame')
  .describe('Server → client realtime frame.')

export type Crate = 'fyrqo' | 'fyrqo-server' | false

// ---------------------------------------------------------------- jobs.json, job records

const Backoff = s.enum(['exponential', 'linear', 'fixed']).named('Backoff')

const JobSpec = s
  .object({
    payload: JsonSchema.optional().describe(
      "The payload's JSON Schema, when the job declares one.",
    ),
    attempts: s.integer().min(1).max(1_000_000).describe('Runs at most, the first included.'),
    backoff: Backoff,
    minDelay: u64().describe('Milliseconds before the first retry.'),
    maxDelay: u64().describe('The longest wait between two runs, in milliseconds.'),
    timeout: u64().describe('Milliseconds one run may take.'),
    concurrency: s.integer().min(1).max(1_000_000).describe('Runs at once, per process.'),
    schedule: s.string().optional().describe('A cron expression (five fields, or `@daily`…).'),
    timezone: s.string().optional().describe("The schedule's IANA time zone. Default UTC."),
    overlap: s
      .boolean()
      .optional()
      .describe('Whether a tick queues a run while the last one waits or runs. Default false.'),
  })
  .named('JobSpec')
  .describe('One job of `src/jobs`, its options resolved.')

const JobsManifest = s
  .object({
    jobs: s.record(JobSpec).default({}).describe('The jobs, by name (the file name).'),
    zones: s
      .record(s.array(s.array(s.number())))
      .default({})
      .describe(
        "The schedules' time zones: `[[from, offset], …]`, the UTC offset in minutes from each instant (ms), for the Rust runtime, which has no time zone database.",
      ),
    names: s
      .record(s.string())
      .default({})
      .describe(
        'What jobs are called in the queue, by their names here: where another app with the same queue has a job of that name.',
      ),
    others: s
      .array(s.string())
      .default([])
      .describe('The jobs of the other apps with the same queue, by their names there.'),
  })
  .named('JobsManifest')
  .describe('`jobs.json`: the jobs the Rust runtime runs, as the TS build read them.')

const JobRecord = s
  .object({
    id: s.string(),
    name: s.string().describe("The job's name."),
    payload: s
      .unknown()
      .optional()
      .describe('What `ctx.jobs.send()` was given (JSON); none for a scheduled run.'),
    attempts: nonNeg().describe('Runs started so far.'),
    runAt: s.number().describe('When it may run next (ms since the epoch).'),
    createdAt: s.number(),
    key: s.string().optional().describe('`send(…, { key })`: one waiting or running job per key.'),
    requestId: s.string().optional().describe('The request that sent it.'),
    error: s.string().optional().describe("The last run's error."),
    failedAt: s.number().optional().describe('When it became a dead letter.'),
  })
  .named('JobRecord')
  .describe(
    'A queued job, as every driver keeps it and as a Cloudflare Queues message carries it: the same on both runtimes.',
  )

/** Every top-level type, and which crate gets its Rust version. Nested named types follow their parent. */
export const SPEC = {
  AppOptions: { schema: AppOptions, crate: 'fyrqo' },
  ClientManifest: { schema: ClientManifest, crate: 'fyrqo' },
  Operation: { schema: Operation, crate: 'fyrqo' },
  RouteRuleSet: { schema: RouteRuleSet, crate: 'fyrqo' },
  ContractSchemas: { schema: ContractSchemas, crate: 'fyrqo' },
  ServeOptions: { schema: ServeOptions, crate: 'fyrqo-server' },
  // `compression` is `boolean | CompressionOptions` (a JSON value in Rust), so the settings get their own type.
  CompressionOptions: { schema: CompressionOptions, crate: 'fyrqo-server' },
  JobsManifest: { schema: JobsManifest, crate: 'fyrqo' },
  JobRecord: { schema: JobRecord, crate: 'fyrqo' },
  SecurityReport: { schema: SecurityReport, crate: 'fyrqo' },
  // `server.tls` is `true` or these: the Rust server reads the union itself (`options::tls_of`).
  TlsOptions: { schema: TlsOptions, crate: 'fyrqo-server' },
  TlsPeer: { schema: TlsPeer, crate: 'fyrqo' },
  Problem: { schema: Problem, crate: false },
  ClientFrame: { schema: ClientFrame, crate: false },
  ServerFrame: { schema: ServerFrame, crate: false },
} as const satisfies Record<string, { schema: { toJsonSchema: unknown }; crate: Crate }>

/**
 * Every named type as defined (before any per-use `.describe()` / `.default()`), so a type's
 * own docs don't pick up a field's. The generator fails if a named type is missing here.
 */
export const NAMED = [
  ApiOptions,
  AdminOptions,
  AppOptions,
  Backoff,
  Builtin,
  ClientCert,
  ClientFrame,
  ClientManifest,
  ClientNavigation,
  CompressionOptions,
  CacheOptions,
  TrailingSlash,
  CacheStoreOptions,
  RevalidateDefaults,
  SentSchemas,
  ContractSchemas,
  CorsOptions,
  Css,
  RouteCss,
  DataOptions,
  Driver,
  DriverOptions,
  Encoding,
  FetchOptions,
  HeaderRule,
  I18nCatalogs,
  I18nCookie,
  I18nLocale,
  I18nPage,
  I18nOptions,
  I18nPlural,
  I18nRouting,
  ImageOptions,
  ImageSource,
  InventoryScript,
  Issue,
  IslandOptions,
  JobDriver,
  JobRecord,
  JobSpec,
  JobsManifest,
  JobsMode,
  JobsOptions,
  SessionOptions,
  RateLimitRule,
  RateLimitKey,
  NamedRateLimit,
  RuleHeaders,
  RuleRevalidate,
  PluginRule,
  RouteRules,
  RulesByPath,
  RouteRuleSet,
  CdnHost,
  CdnOptions,
  JsonSchema,
  Levels,
  LimitOptions,
  PathRule,
  RouteLists,
  Operation,
  SecurityCheck,
  Preference,
  PreferencesOptions,
  Prerender,
  Problem,
  RealtimeOptions,
  ReportedHeader,
  ReportedScript,
  ScriptInventory,
  ScriptReason,
  SecurityReport,
  SecurityReportOptions,
  ForwardedHeaders,
  ServeOptions,
  ServerFrame,
  ShutdownOptions,
  TlsOptions,
  TlsPeer,
  StaticOptions,
  Transport,
  UnlistedScript,
  VersionRule,
]
