import type { Spec } from '#config'
import * as d from '#config/all-defaults'
import { SCHEMAS, TYPE_SOURCES } from './create-options.ts'
import { resourceSpec } from './resource-options.ts'

const str = (doc: string, def?: unknown): Spec => ({ type: 'string', doc, default: def })
const num = (doc: string, def?: unknown): Spec => ({ type: 'number', doc, default: def })
const bool = (doc: string, def?: unknown): Spec => ({ type: 'boolean', doc, default: def })
/** A whole number of at least `min`: a count, or a time in whole units. */
const whole = (doc: string, def: unknown, min: number): Spec => ({
  type: 'number',
  doc,
  default: def,
  min,
  integer: true,
})

/** A path in a rule: a base path, or `{ path, exact: true }` for that path alone. */
const pathRule: Spec = {
  type: 'union',
  of: [
    { type: 'string', doc: 'A base path: it and every path under it.' },
    {
      type: 'object',
      doc: 'A path, alone with `exact: true`.',
      keys: { path: str('The path.'), exact: bool('`true`: this path alone.', false) },
    },
  ],
  doc: 'A base path (`/api`), or `{ path, exact: true }`.',
}

const cors: Spec = {
  type: 'object',
  doc: 'Cross-origin access for browsers on other origins (a frontend served elsewhere). Off unless set.',
  keys: {
    origins: {
      type: 'array',
      of: { type: 'string' },
      doc: 'Allowed origins, e.g. `["https://app.example.com"]`, or `["*"]` for any (never with credentials).',
    },
    credentials: bool('Allow cookies and auth headers.', false),
    methods: {
      type: 'array',
      of: { type: 'string' },
      doc: 'Allowed methods.',
      default: d.CORS_METHODS,
    },
    headers: {
      type: 'array',
      of: { type: 'string' },
      doc: 'Allowed request headers. Default: whatever the preflight asks for.',
    },
    exposeHeaders: {
      type: 'array',
      of: { type: 'string' },
      doc: 'Response headers scripts may read.',
    },
    maxAge: num('Seconds browsers may cache a preflight.', d.CORS_MAX_AGE),
  },
}

const NULL: Spec = { type: 'enum', values: [null] }
/** A rule's value, or `null` to turn the key off. */
const orNull = (spec: Spec, doc: string): Spec => ({ type: 'union', of: [spec, NULL], doc })

/** The keys of a route rule (RFC 0019 §7), as `rules` in the config takes them. */
const routeRules: Spec = {
  type: 'object',
  doc: 'The rules of the paths this pattern matches; `null` turns a key off.',
  keys: {
    cache: orNull(
      {
        type: 'union',
        of: [
          { type: 'string' },
          { type: 'enum', values: [false] },
          {
            type: 'object',
            keys: {
              public: { type: 'boolean' },
              private: { type: 'boolean' },
              noStore: { type: 'boolean' },
              noCache: { type: 'boolean' },
              mustRevalidate: { type: 'boolean' },
              immutable: { type: 'boolean' },
              maxAge: { type: 'number' },
              sMaxAge: { type: 'number' },
              staleWhileRevalidate: { type: 'number' },
            },
          },
        ],
      },
      '`Cache-Control` when the handler sets none: a string, `false` (`no-store`) or `{ public: true, maxAge: 60 }`.',
    ),
    rateLimit: orNull(
      {
        type: 'object',
        keys: {
          limit: num('Requests allowed per window.'),
          window: num('The window, in seconds.'),
          key: { type: 'enum', values: ['ip', 'session', 'global'], default: d.RATE_LIMIT_KEY },
        },
      },
      'One limit for the paths (the most specific level wins): past it, a 429 with the `RateLimit` headers. A build error on the static adapter.',
    ),
    headers: orNull(
      { type: 'record', of: { type: 'union', of: [{ type: 'string' }, NULL] } },
      'Response headers by name, merged by name with the other levels; `null` removes one.',
    ),
    cors: orNull(
      { type: 'union', of: [cors, { type: 'enum', values: [false] }] },
      'Cross-origin access for these paths, in place of `backend.cors`.',
    ),
    bodyLimit: orNull({ type: 'number' }, 'Largest request body, in bytes (413 above).'),
    timeout: orNull(
      { type: 'union', of: [{ type: 'number' }, { type: 'string' }] },
      "Milliseconds (or `'30s'`) the route may take to answer: a 504 past it.",
    ),
    revalidate: orNull(
      {
        type: 'union',
        of: [
          { type: 'number' },
          {
            type: 'object',
            keys: {
              after: { type: 'number' },
              every: { type: 'number' },
              stale: { type: 'union', of: [{ type: 'number' }, { type: 'enum', values: [false] }] },
              tags: { type: 'array', of: { type: 'string' } },
            },
          },
        ],
      },
      'Keep the answers in the response cache and refresh them: seconds, or `{ after, every, stale, tags }`.',
    ),
    prerender: orNull({ type: 'boolean' }, 'Render the pages once, at build time.'),
  },
}

const navigation: Spec = {
  type: 'union',
  doc: '`document`: normal page loads, 0 KB of JS. `client`: in-place navigation with navigation state.',
  default: d.NAVIGATION,
  of: [
    { type: 'enum', values: ['document', 'client'] },
    {
      type: 'object',
      keys: {
        mode: {
          type: 'enum',
          values: ['client'],
          doc: 'The object form is client navigation: its other keys tune it.',
        },
        prefetch: {
          type: 'enum',
          values: ['hover', 'viewport', 'none'],
          doc: 'When to fetch pages ahead.',
          default: d.NAV_PREFETCH,
        },
        viewTransition: bool('Animate page swaps.', d.NAV_VIEW_TRANSITION),
        showAfter: num('Milliseconds before `<html data-nav>` is set.', d.NAV_SHOW_AFTER),
        prefetchTtl: num('Milliseconds a prefetched page stays fresh.', d.NAV_PREFETCH_TTL),
        cssTimeout: num(
          "Milliseconds to wait for the next page's new stylesheets (`css.split`) before swapping anyway.",
          d.NAV_CSS_TIMEOUT,
        ),
      },
    },
  ],
}

export const appSpec: Spec = {
  type: 'object',
  doc: 'Document and request handling options.',
  keys: {
    lang: str('`<html lang>`.', d.LANG),
    prerender: {
      type: 'enum',
      values: ['conservative', 'moderate', 'eager', false],
      doc: 'Speculation Rules eagerness, or `false`.',
      default: d.SPECULATION_EAGERNESS,
    },
    viewTransitions: bool('Cross-document View Transitions.', d.VIEW_TRANSITIONS),
    viewport: {
      type: 'union',
      of: [{ type: 'string' }, { type: 'enum', values: [false] }],
      doc: '`content` of the `<meta name="viewport">` of every page, or `false` for no tag.',
      default: d.VIEWPORT,
    },
    etag: bool(
      '`true`: a weak `ETag` on pages and `json()` responses, with a 304 when the request has it. Off, no hash of the body is taken. Now the `etag()` plugin (`fyrqo/plugins`); works until 1.0.',
      d.ETAG,
    ),
    head: str('Extra HTML appended to every `<head>`.'),
    beforePaint: {
      type: 'array',
      of: { type: 'string' },
      doc: 'Modules that run in `<head>` before the first paint (`export default beforePaint(…)` from `fyrqo/before-paint`): paths in the app, or package specifiers. Each becomes a minified inline script on every page.',
    },
    beforePaintMaxBytes: num(
      'The most bytes a before-paint script may have once minified: the build fails over it, since these scripts block rendering.',
      d.BEFORE_PAINT_MAX_BYTES,
    ),
    navigation,
    renderTimeout: num('Milliseconds a page may wait for its data.', d.RENDER_TIMEOUT),
    deferMaxTasks: whole(
      '`ctx.defer` tasks running at once per instance. Past it a response waits for its own deferred work: back-pressure, nothing dropped. `0`: every response waits for its own.',
      d.BACKGROUND_MAX_TASKS,
      0,
    ),
    trailingSlash: {
      type: 'enum',
      values: ['never', 'always', 'ignore'],
      doc: "`never`: `/about/` gets a 308 to `/about`. `always`: `/about` gets a 308 to `/about/` (paths with a file extension and realtime channels aside). `ignore`: both URLs serve the page, and its canonical link is the one without the slash. Fyrqo's servers do the same for prerendered pages; on Cloudflare the static files follow `never` or `always`.",
      default: d.TRAILING_SLASH,
    },
    csrf: bool(
      'Refuse form posts from other sites with 403. `false` lets every site post (`trustedOrigins` lets some).',
      d.CSRF,
    ),
    trustedOrigins: {
      type: 'array',
      of: { type: 'string' },
      doc: 'Other origins allowed to submit forms here.',
    },
    islands: {
      type: 'object',
      doc: 'Islands.',
      keys: {
        lifecycle: bool(
          'Set `data-fyrqo-state` and dispatch a bubbling `fyrqo:island-state` event for waiting, loading, ready and error on each island host.',
          d.ISLAND_LIFECYCLE,
        ),
        propsWarn: num(
          "Bytes of an island's props, as JSON, past which `fyrqo dev` warns: they are in the HTML of every page that renders it. `0`: never.",
          d.ISLAND_PROPS_WARN_BYTES,
        ),
        visibleMargin: str(
          'How far outside the viewport a `client:visible` island starts loading: an IntersectionObserver `rootMargin` (`200px`, `50%`, `0px` for only once it shows).',
          d.ISLAND_VISIBLE_MARGIN,
        ),
        idleTimeout: num(
          'Milliseconds an island waiting for an idle browser (`client:idle`, and `client:visible` once in view) waits at most: a busy page or a hidden tab may never be idle.',
          d.ISLAND_IDLE_TIMEOUT,
        ),
        idleFallback: num(
          'Milliseconds before such an island starts in a browser without `requestIdleCallback`.',
          d.ISLAND_IDLE_FALLBACK,
        ),
        preload: bool(
          'A `modulepreload` in `<head>` for each `client:load` island.',
          d.ISLAND_PRELOAD,
        ),
      },
    },
    session: {
      type: 'object',
      doc: '`ctx.session`: data kept for a visitor in an encrypted, signed cookie (AES-256-GCM, both runtimes). Use `sessions()` from `fyrqo/plugins`. This key works until 1.0.',
      keys: {
        cookie: str(
          "The session cookie's name. `__Host-` makes browsers require Secure, Path=/ and no Domain; it is dropped in `fyrqo dev`.",
          d.SESSION_COOKIE,
        ),
        maxAge: num(
          'Seconds a session lasts from when it starts (absolute timeout).',
          d.SESSION_MAX_AGE,
        ),
        idle: num(
          'Seconds without a request after which a session ends (idle timeout).',
          d.SESSION_IDLE,
        ),
        secretEnv: str(
          'The environment variable (or platform binding) holding the session keys, comma-separated: the first encrypts, any decrypts, so keys rotate without signing anyone out. 32+ characters each.',
          d.SESSION_SECRET_ENV,
        ),
        store: {
          type: 'enum',
          values: ['cookie', 'kv'],
          doc: "Where the data is: `cookie`, encrypted in the cookie (nothing to set up); `kv`, in `ctx.kv` under the session's id with only the id in the cookie, so a session can be ended on the server (delete its key) and hold more than a cookie can. A `SessionStore` of your own goes where the handler is made (`createApp`, TS runtime; `App::builder().session_store(…)` in Rust).",
          default: d.SESSION_STORE,
        },
      },
    },
    rateLimit: {
      type: 'record',
      of: {
        type: 'object',
        keys: {
          limit: num('Requests allowed per window.'),
          window: num('The window, in seconds.'),
          key: {
            type: 'enum',
            values: ['ip', 'session', 'global'],
            doc: "Who a count is for: the client's address, `ctx.session.id`, or everyone together.",
            default: d.RATE_LIMIT_KEY,
          },
        },
      },
      doc: "Rate limits by path (`{ '/login': { limit: 5, window: 60 } }`; a path covers what is under it), counted in `ctx.kv`: past the limit, a 429 with the IETF `RateLimit` headers and `Retry-After`. A route's `export const rateLimit` adds its own. Both runtimes. Now the `rateLimit()` plugin (`fyrqo/plugins`); works until 1.0.",
    },
    cdn: {
      type: 'object',
      doc: 'Purging a CDN by tag, off unless set: `revalidateTag()` drops the copies of the host `host` names too (a failure is logged). Both runtimes. For another CDN, export `cdn` from src/hooks.ts (TypeScript runtime only). Now `cache({ cdn })` (`fyrqo/plugins`); works until 1.0.',
      keys: {
        host: {
          type: 'enum',
          values: ['cloudflare', 'vercel', 'netlify'],
          doc: 'Whose purge API to call. Never inferred from the adapter.',
        },
        tagHeader: str(
          `The response header that tags the answers of routes with \`revalidate.tags\`. Default \`${d.CDN_CLOUDFLARE_TAG_HEADER}\`, \`${d.CDN_VERCEL_TAG_HEADER}\` or \`${d.CDN_NETLIFY_TAG_HEADER}\`, by host.`,
        ),
        env: {
          type: 'object',
          doc: 'The environment variables that hold the credentials.',
          keys: {
            token: str(
              `The API token. Default \`${d.CDN_CLOUDFLARE_TOKEN_ENV}\`, \`${d.CDN_VERCEL_TOKEN_ENV}\` or \`${d.CDN_NETLIFY_TOKEN_ENV}\`, by host.`,
            ),
            zone: str('Cloudflare: the zone id.', d.CDN_CLOUDFLARE_ZONE_ENV),
            project: str('Vercel: the project id or name.', d.CDN_VERCEL_PROJECT_ENV),
            team: str('Vercel: the team id.', d.CDN_VERCEL_TEAM_ENV),
            site: str('Netlify: the site id.', d.CDN_NETLIFY_SITE_ENV),
          },
        },
      },
    },
    revalidate: {
      type: 'object',
      doc: "Defaults for the routes' `export const revalidate`.",
      keys: {
        stale: {
          type: 'union',
          of: [{ type: 'number' }, { type: 'boolean' }],
          doc: "Seconds past `after` a stale copy may be served while a fresh one renders, for routes that don't set `stale`. `false`: never serve a stale copy; the request waits for the fresh one.",
          default: d.REVALIDATE_STALE,
        },
      },
    },
    cache: {
      type: 'object',
      doc: 'The response cache of routes with `revalidate`. Now the `cache()` plugin (`fyrqo/plugins`); works until 1.0.',
      keys: {
        store: {
          type: 'union',
          doc: 'Where cached responses live. Default: in memory, per instance.',
          of: [
            {
              type: 'object',
              keys: {
                driver: {
                  type: 'enum',
                  values: ['memory', 'cloudflare-kv'],
                  doc: '`cloudflare-kv`: Workers KV, shared by every isolate and location (eventually consistent).',
                  default: d.CACHE_STORE_DRIVER,
                },
                binding: str('Workers KV binding name (`cloudflare-kv`).'),
                prefix: str(
                  'Key prefix of the cached responses in a shared store (`cloudflare-kv`). Two apps that share one KV namespace need a prefix each.',
                  d.CACHE_KV_PREFIX,
                ),
              },
            },
            {
              type: 'object',
              open: true,
              doc: 'A `CacheStore` of your own (`get`, `set`, `delete`, `keys`), for a handler made in code. TS runtime.',
              keys: {
                get: {
                  type: 'function',
                  doc: 'Read a cached response by key from a custom store.',
                },
                set: { type: 'function', doc: 'Write a cached response to a custom store.' },
                delete: {
                  type: 'function',
                  doc: 'Remove a cached response by key from a custom store.',
                },
              },
            },
          ],
        },
        maxEntries: num(
          'Responses kept by the default in-memory cache; also bounds the tags and `every` timers kept.',
          d.CACHE_MAX_ENTRIES,
        ),
        maxHosts: num(
          'Hosts `revalidatePath` remembers for a custom store that has no `keys()`; the oldest is forgotten first, and its copies wait for `revalidate`. Raise it when one server answers for more hosts. TS runtime.',
          d.CACHE_MAX_HOSTS,
        ),
      },
    },
  },
}

const perStage = (of: Spec, doc: string, def?: unknown): Spec => ({
  type: 'env',
  of,
  doc,
  default: def,
})

/** HTTPS (`server.tls`, and a service's `tls`). */
const tlsSpec: Spec = {
  type: 'union',
  of: [
    { type: 'boolean' },
    {
      type: 'object',
      keys: {
        cert: str(
          'The certificate chain: a PEM file, or the PEM itself. With neither `cert` nor `key`, a self-signed certificate is made.',
        ),
        key: str('Its private key: a PEM file, or the PEM itself.'),
        http3: bool(
          'HTTP/3 (QUIC, over UDP) on the same port, advertised with `Alt-Svc`. Available on Rust and on Bun TCP listeners without client certificates or PROXY headers.',
          d.TLS_HTTP3,
        ),
        altSvcMaxAge: whole(
          'With `http3`: seconds `Alt-Svc` tells browsers HTTP/3 stays available on this port (`ma=`). Rust honors this setting. Bun controls its own value.',
          d.ALT_SVC_MAX_AGE,
          0,
        ),
        reload: num(
          'Seconds between checks for a renewed certificate, used without a restart. `0`: never.',
          d.TLS_RELOAD,
        ),
        clientCa: str(
          'Mutual TLS: the CA certificates (a PEM file, or the PEM) a client certificate must be signed by. The verified one is `ctx.tls.peer`. Off unless set.',
        ),
        clientCert: {
          type: 'enum',
          values: ['require', 'request'],
          doc: "With `clientCa`: `'require'` refuses a handshake without a certificate it signed; `'request'` lets the request through without one (`ctx.tls.peer` is `undefined`).",
          default: d.TLS_CLIENT_CERT,
        },
        selfSignedDays: num(
          `Days a self-signed certificate is valid. It is kept in \`${d.WORK_DIR}/${d.TLS_SELF_SIGNED_DIR}/\` and made again at start once it expires or the names change.`,
          d.TLS_SELF_SIGNED_DAYS,
        ),
      },
    },
  ],
  doc: 'HTTPS: TLS 1.2 and 1.3, with HTTP/2 or HTTP/1.1 chosen per connection. Off unless set: plain HTTP and WebSocket (a proxy or the platform usually ends TLS). `true` (or no `cert` and `key`): a self-signed certificate for `localhost`, the host names and the listen addresses, which clients will not trust. `FYRQO_TLS_CERT` and `FYRQO_TLS_KEY` (both) set the files at deploy time, and with `tls` unset turn it on; `false` keeps plain HTTP whatever they say, with a warning.',
  default: false,
}

/** The route lists (`backend.routes`, and a service's `routes`). */
const routeListsSpec: Spec = {
  type: 'object',
  doc: 'Which routes this build serves. None set: every route. A route left out is not built and answers 404; `--include` / `--exclude` or `FYRQO_ROUTES_INCLUDE` / `FYRQO_ROUTES_EXCLUDE` narrow it at deploy time.',
  keys: {
    include: {
      type: 'array',
      of: pathRule,
      doc: 'Only the routes under these paths: `/api` is `/api` and everything under it; `*` is one segment.',
    },
    exclude: {
      type: 'array',
      of: pathRule,
      doc: 'The routes under these paths are left out, after `include`.',
    },
  },
}

/** Environment variables (`env`, and a service's `env`). */
const envSpec: Spec = {
  type: 'object',
  doc: 'Environment variables: which ones browser code may read, and which ones the server needs.',
  keys: {
    publicPrefix: str(
      'Variables whose name starts with this are public: `import.meta.env.<name>` is inlined into browser code at build time. Every other variable stays on the server.',
      d.ENV_PUBLIC_PREFIX,
    ),
    public: {
      type: 'record',
      of: { type: 'object', keys: { required: bool('It must be set at build time.', false) } },
      doc: 'The public variables the app reads (`{ FYRQO_PUBLIC_API_URL: { required: true } }`). `fyrqo sync` types them, and the build fails when a `required` one is not set.',
    },
    server: {
      type: 'record',
      of: {
        type: 'object',
        keys: { required: bool('It must be set when the server starts.', false) },
      },
      doc: 'The variables only the server reads (`{ DATABASE_URL: { required: true } }`). The server refuses to start, on both runtimes, when a `required` one is not set.',
    },
    scan: bool(
      "Search the browser build for the values of server variables (those in `env.server` and in the app's `.env` files) and fail the build on a match.",
      d.ENV_SCAN,
    ),
    scanMinLength: num(
      'The scan skips server variables whose value is shorter than this many characters: a short value is found by chance.',
      d.ENV_SCAN_MIN_LENGTH,
    ),
  },
}

export const serverSpec: Spec = {
  type: 'object',
  doc: 'The production server. Flags (`--port`, `--host`, `--mode`, `--workers`) and `PORT` / `HOST` / `FYRQO_WORKERS` override it.',
  keys: {
    port: num('Port.', d.SERVER_PORT),
    host: str('Interface.', d.SERVER_HOST),
    workers: {
      type: 'union',
      of: [{ type: 'enum', values: ['auto'] }, { type: 'number' }],
      doc: "How many run requests in parallel: worker threads on Rust, processes sharing the port on TypeScript (Bun on Linux, Node, Deno on Linux). `'auto'`: every core the process may use. `--workers` and `FYRQO_WORKERS` override it.",
      default: d.SERVER_WORKERS,
    },
    reserve: num(
      'The part of the CPU the server leaves free: above `1 - reserve`, new requests wait in `queue` and running ones go on. Health and readiness are answered at once. `0` turns it off.',
      d.SERVER_RESERVE,
    ),
    queue: num(
      'Requests that may wait while the server is at its limit. Past it: `503` with `Retry-After` (`retryAfter`), counted in the metrics.',
      d.SERVER_QUEUE,
    ),
    reserveInterval: whole(
      'Milliseconds between two measurements of the CPU the server uses, for `reserve`: shorter follows a peak sooner, and measures more often.',
      d.CAPACITY_INTERVAL,
      1,
    ),
    retryAfter: whole(
      '`Retry-After` seconds of the `503` a full `queue` answers.',
      d.CAPACITY_RETRY_AFTER,
      0,
    ),
    restartDelay: whole(
      'Milliseconds before a TypeScript worker process (a thread on Deno) that died is started again: it keeps one that dies at once from restarting in a tight loop. Rust workers are threads of one process.',
      d.WORKER_RESTART_DELAY,
      0,
    ),
    static: {
      type: 'object',
      doc: "Static files (the build's client folder).",
      keys: {
        immutablePrefix: str(
          'URL prefix of the files cached for good (`immutableCacheControl`). Default: `assetsPrefix`.',
        ),
        immutableCacheControl: str('`cache-control` for hashed assets.', d.CACHE_IMMUTABLE),
        cacheControl: str('`cache-control` for other files.', d.CACHE_REVALIDATE),
        htmlExtension: bool('Serve `/about` from `about.html`.', d.STATIC_HTML_EXTENSION),
        index: {
          type: 'union',
          of: [{ type: 'string' }, { type: 'enum', values: [false] }],
          doc: 'File for `/`.',
          default: d.INDEX_FILE,
        },
        ranges: bool('Answer `Range` requests.', d.STATIC_RANGES),
        etag: bool(
          '`true`: an `ETag` from the size and date of each file, with a 304 when the request has it.',
          d.STATIC_ETAG,
        ),
        lastModified: bool(
          '`Last-Modified` on each file, with a 304 for `If-Modified-Since`.',
          d.STATIC_LAST_MODIFIED,
        ),
        dotfiles: bool('Serve dotfiles.', d.STATIC_DOTFILES),
        types: { type: 'record', of: { type: 'string' }, doc: 'Media types by extension.' },
      },
    },
    compression: {
      type: 'union',
      doc: 'Compression of text responses: `true`, or settings, turn it on. Now the `compression()` plugin (`fyrqo/plugins`); works until 1.0.',
      default: d.COMPRESSION,
      of: [
        { type: 'boolean' },
        {
          type: 'object',
          keys: {
            enabled: bool('Compress (giving the settings turns it on).', true),
            encodings: {
              type: 'array',
              of: { type: 'enum', values: ['br', 'gzip'] },
              doc: 'Preference order.',
              default: d.COMPRESS_ENCODINGS,
            },
            minBytes: num('Smaller bodies are sent as is.', d.COMPRESS_MIN_BYTES),
            types: {
              type: 'any',
              doc: 'Media types to compress: a RegExp or its source string.',
              default: d.COMPRESSIBLE,
            },
            brotliQuality: {
              type: 'object',
              keys: {
                dynamic: num(
                  'Brotli quality (0 to 11) for a response compressed as it is sent.',
                  d.BROTLI_QUALITY,
                ),
                static: num(
                  'Brotli quality for a hashed asset: compressed once, then kept.',
                  d.BROTLI_QUALITY_STATIC,
                ),
              },
            },
            gzipLevel: {
              type: 'object',
              keys: {
                dynamic: num(
                  'Gzip level (1 to 9) for a response compressed as it is sent.',
                  d.GZIP_LEVEL,
                ),
                static: num(
                  'Gzip level for a hashed asset: compressed once, then kept.',
                  d.GZIP_LEVEL_STATIC,
                ),
              },
            },
            cacheEntries: num('Hashed assets kept compressed in memory.', d.COMPRESS_CACHE_ENTRIES),
          },
        },
      ],
    },
    limits: {
      type: 'object',
      doc: 'Request limits.',
      keys: {
        bodyBytes: num('Largest request body (413 above).', d.BODY_LIMIT),
        headersTimeout: num('Milliseconds to receive the headers.', d.HEADERS_TIMEOUT),
        requestTimeout: num('Milliseconds to receive the whole request.', d.REQUEST_TIMEOUT),
        keepAliveTimeout: num('Seconds an idle connection stays open.', d.KEEP_ALIVE_TIMEOUT),
      },
    },
    fetch: {
      type: 'object',
      doc: '`fetch` in server code (loaders, actions, endpoints, hooks), on both runtimes.',
      keys: {
        timeoutMs: num(
          'Milliseconds a whole call may take, redirects and reading the body included; a `signal` may end it sooner.',
          d.FETCH_TIMEOUT,
        ),
        responseBytes: num(
          'Bytes `text()` and `json()` read into memory, after decompression; past it they throw.',
          d.FETCH_RESPONSE_BYTES,
        ),
        redirects: num('Redirects one call follows; one more makes it throw.', d.FETCH_REDIRECTS),
        connectionsPerHost: num(
          'Calls to one origin waiting for an answer at a time; further calls wait their turn, inside their timeout. A turn ends when the answer arrives, before its body is read. Not on Cloudflare, which sets its own.',
          d.FETCH_CONNECTIONS_PER_HOST,
        ),
        idlePerHost: num(
          'Idle connections to one origin kept for reuse. Rust server; Bun, Node and Deno keep their own pools.',
          d.FETCH_IDLE_PER_HOST,
        ),
        idleMs: num(
          'Milliseconds an idle connection is kept. Rust server; Bun, Node and Deno keep their own pools.',
          d.FETCH_IDLE_MS,
        ),
        allow: {
          type: 'array',
          of: { type: 'string' },
          doc: 'Hosts calls may reach (`api.example.com`, `localhost:8080`, `*.example.com` for its subdomains), checked on every redirect too. Any host when unset; set it when URLs are built from input.',
        },
      },
    },
    trustProxy: {
      type: 'union',
      of: [{ type: 'boolean' }, { type: 'number' }],
      doc: 'Trust `Forwarded` / `X-Forwarded-*`: `true`, or the number of proxies.',
      default: false,
    },
    requestId: {
      type: 'union',
      of: [
        { type: 'boolean' },
        { type: 'object', keys: { header: str('Header name.', d.REQUEST_ID_HEADER) } },
      ],
      doc: 'Request ids. Off by default. Use `requestId()` from `fyrqo/plugins`. This key works until 1.0.',
      default: false,
    },
    health: {
      type: 'union',
      of: [
        perStage({ type: 'boolean' }, ''),
        {
          type: 'object',
          keys: {
            path: str('Liveness path: 200 while serving, 503 while draining.', d.HEALTH_PATH),
            readyPath: str(
              'Readiness path: 503 until `init` in `src/hooks.ts` has finished, and while draining.',
              d.READY_PATH,
            ),
          },
        },
      ],
      doc: 'Health and readiness endpoints. Off by default. Use `health()` from `fyrqo/plugins`. This key works until 1.0.',
      default: false,
    },
    metrics: {
      type: 'union',
      of: [
        perStage({ type: 'boolean' }, ''),
        {
          type: 'object',
          keys: {
            path: str('Path.', d.METRICS_PATH),
            buckets: {
              type: 'array',
              of: { type: 'number' },
              doc: 'Upper bounds of the duration histogram, in seconds.',
              default: d.METRICS_BUCKETS,
            },
          },
        },
      ],
      doc: `Prometheus metrics. Off by default. With \`${d.METRICS_TOKEN_ENV}\` set, the endpoint wants that bearer token. Use \`metrics()\` from \`fyrqo/plugins\`. This key works until 1.0.`,
      default: false,
    },
    profile: {
      type: 'union',
      of: [
        perStage({ type: 'boolean' }, ''),
        {
          type: 'object',
          keys: {
            path: str('Path.', d.PROFILE_PATH),
            heap: {
              type: 'boolean',
              doc: 'Rust: build the binary with the heap profiler, which counts every allocation by where it was made (slower; for a profiling deploy). TS hosts take heap snapshots without it.',
              default: false,
            },
            cpu: {
              type: 'boolean',
              doc: 'Rust: build the binary with the CPU profiler (pprof), for `?cpu=<seconds>`. It costs nothing until a profile is asked for. TS hosts take CPU profiles without it.',
              default: false,
            },
            cpuMaxSeconds: whole(
              "The longest CPU profile one request may ask for, in seconds (`?cpu=<seconds>`): the request holds the process's profiler that long.",
              d.PROFILE_CPU_MAX_SECONDS,
              1,
            ),
            slow: {
              type: 'number',
              doc: 'Milliseconds: a request slower than this is logged as one JSON line (`{"slow":{…}}`, on stderr) with its id, method, path, route, status, total time and phases. Off unless set; every request is then timed.',
            },
          },
        },
      ],
      doc: `Memory readings at an endpoint, heap profiles (\`?heap\`) and CPU profiles (\`?cpu=<seconds>\`) on request, and \`Server-Timing\` with each request's phases. Off by default. With \`${d.PROFILE_TOKEN_ENV}\` set, the endpoint and \`Server-Timing\` want that bearer token (\`Authorization: Bearer …\` on the request); without it, outside \`dev\`, neither heap and CPU profiles nor \`Server-Timing\` are served, since they show the heap's contents and the app's inner workings. Use \`profile()\` from \`fyrqo/plugins\`. This key works until 1.0.`,
      default: false,
    },
    telemetry: {
      type: 'union',
      of: [
        perStage({ type: 'boolean' }, ''),
        {
          type: 'object',
          keys: {
            endpoint: str(
              `The collector's OTLP/HTTP address (spans to \`/v1/traces\`, metrics to \`/v1/metrics\`). \`${d.OTEL_ENDPOINT_ENV}\` overrides it.`,
              d.OTLP_ENDPOINT,
            ),
            serviceName: str(
              `\`service.name\` on everything sent. \`${d.OTEL_SERVICE_NAME_ENV}\` overrides it.`,
              d.TELEMETRY_SERVICE_NAME,
            ),
            headers: {
              type: 'record',
              of: { type: 'string' },
              doc: `Headers on every send (a vendor's key). \`${d.OTEL_HEADERS_ENV}\` (\`k=v,k2=v2\`) adds to them; keep keys there, not in the config.`,
            },
            interval: num('Milliseconds between sends.', d.OTLP_INTERVAL),
            batch: whole('Spans per request to the collector.', d.OTLP_BATCH, 1),
            queue: whole(
              'Spans held while the collector is slow or away; past it the oldest go, counted as dropped.',
              d.OTLP_QUEUE,
              1,
            ),
            sample: num(
              "Share of new traces recorded, 0 to 1. A trace continued from `traceparent` keeps its caller's choice.",
              d.TELEMETRY_SAMPLE,
            ),
          },
        },
      ],
      doc: 'OpenTelemetry traces and metrics, sent to a collector. Off by default. Use `telemetry()` from `fyrqo/plugins`. This key works until 1.0.',
      default: false,
    },
    logs: {
      type: 'union',
      of: [
        perStage({ type: 'boolean' }, ''),
        {
          type: 'object',
          keys: {
            format: {
              type: 'enum',
              values: ['json', 'text'],
              doc: 'How a request is written: one JSON object per line (when not set), or plain text.',
            },
            redact: {
              type: 'array',
              of: { type: 'string' },
              doc: 'More query parameters whose values are written as `[redacted]`, in any case. `token`, `code`, `password`, `secret`, `key`, `signature` and the like always are.',
            },
          },
        },
      ],
      doc: 'Access logs. Off by default. Use `logs()` from `fyrqo/plugins`. This key works until 1.0.',
      default: false,
    },
    jobs: {
      type: 'enum',
      values: ['on', 'off', 'only'],
      doc: 'Where jobs run in this server: `on` (next to HTTP), `off` (HTTP only), `only` (jobs and schedules, no HTTP). `--jobs` and `FYRQO_JOBS` override it.',
      default: d.JOBS_MODE,
    },
    shutdown: {
      type: 'object',
      doc: 'Graceful shutdown.',
      keys: {
        signals: {
          type: 'union',
          of: [
            { type: 'array', of: { type: 'string' } },
            { type: 'enum', values: [false] },
          ],
          doc: 'Signals that stop the server.',
          default: d.SHUTDOWN_SIGNALS,
        },
        timeout: num('Milliseconds in-flight requests get to finish.', d.SHUTDOWN_TIMEOUT),
      },
    },
    tls: tlsSpec,
    listen: {
      type: 'array',
      of: { type: 'string' },
      doc: "Addresses to listen on, each opened: `'0.0.0.0:3000'`, `'[::]:3000'`, `'unix:/run/app.sock'`. Set, it replaces `port` and `host`; `--port`, `--host`, `PORT` and `HOST` replace it at deploy time. An address the host can't open stops the start. Off unless set.",
    },
    admin: {
      type: 'object',
      doc: 'A second, plain-HTTP listener for `health`, `metrics` and `profile`: set, they are served there only, never on the public addresses. Off unless set.',
      keys: {
        port: num('Port. `0` picks a free one.'),
        host: str('Interface.', d.SERVER_HOST),
      },
    },
    proxyProtocol: bool(
      'Every connection starts with a PROXY protocol v1 or v2 header (from a layer-4 load balancer): its source address is the client address, and a connection without one is refused.',
      false,
    ),
  },
}

const rustFactory: Spec = {
  type: 'object',
  keys: {
    rust: str(
      'Factory in an application crate, e.g. my_store::driver. It returns an Arc implementing the matching storage trait.',
    ),
  },
}

/** A built-in KV store (`data.kv`, each of `data.kvs`). */
const kvStore: Spec = {
  type: 'object',
  doc: 'Key-value store. Default: in memory.',
  keys: {
    driver: {
      type: 'union',
      of: [{ type: 'enum', values: ['memory', 'sqlite', 'cloudflare-kv'] }, rustFactory],
      doc: 'Where values live (`cloudflare-kv`: Workers KV, both runtimes on Cloudflare).',
      default: d.KV_DRIVER,
    },
    path: str('SQLite file.', d.SQLITE_PATH),
    binding: str('Workers KV binding name (`cloudflare-kv`).'),
  },
}

/** A built-in database (`data.db`, each of `data.dbs`). */
const database: Spec = {
  type: 'object',
  doc: 'SQL database. Off unless set.',
  keys: {
    driver: {
      type: 'union',
      of: [{ type: 'enum', values: ['sqlite', 'd1'] }, rustFactory],
      doc: 'The database driver (`d1`: Cloudflare D1, both runtimes on Cloudflare).',
    },
    path: str('SQLite file.', d.SQLITE_PATH),
    binding: str('D1 binding name (`d1`).'),
  },
}

const deployCount: Spec = { type: 'number', min: 1, integer: true }
const proxyEndpoint: Spec = {
  type: 'union',
  of: [
    { ...deployCount },
    {
      type: 'object',
      keys: {
        host: str('Numeric IP address.', d.PROXY_HOST),
        port: { ...deployCount, doc: 'TCP port.' },
      },
    },
  ],
}
const deploymentSpec: Spec = {
  type: 'union',
  doc: 'Opt in to deployment on a configured target. Set false to disable inherited deployment.',
  of: [
    { type: 'enum', values: [false] },
    {
      type: 'object',
      keys: {
        strategy: {
          type: 'enum',
          values: ['blue-green'],
          doc: 'Prepare one slot while the other serves traffic.',
        },
        target: { type: 'string', doc: 'Operator profile under FYRQO_DEPLOY_HOME.' },
        peers: bool('Notify both application instances on their private sockets during handoff.'),
        proxy: {
          type: 'union',
          doc: 'Serve TCP traffic through Fyrqo. False delegates routing to the target.',
          of: [
            { type: 'enum', values: [false] },
            {
              type: 'object',
              keys: {
                listen: { ...proxyEndpoint, doc: 'Stable frontend port or IP and port.' },
                blue: { ...proxyEndpoint, doc: 'Private blue endpoint.' },
                green: { ...proxyEndpoint, doc: 'Private green endpoint.' },
                connectTimeout: {
                  ...deployCount,
                  doc: 'Backend connection timeout in milliseconds. Uses the readiness timeout when omitted.',
                },
                idleTimeout: {
                  ...deployCount,
                  doc: 'Optional idle connection timeout in milliseconds.',
                },
                maxConnections: {
                  ...deployCount,
                  doc: 'Maximum concurrent connections at this frontend.',
                },
              },
            },
          ],
        },
        isolation: {
          doc: 'Required workload isolation. Protected targets require a verified attestation receipt.',
          default: d.DEPLOY_ISOLATION,
          type: 'enum',
          values: ['standard', 'sev-snp', 'confidential-container'],
        },
        state: {
          doc: 'How the app keeps data across releases.',
          default: d.DEPLOY_STATE,
          type: 'enum',
          values: ['stateless', 'shared', 'transfer'],
        },
        retain: {
          ...deployCount,
          min: 2,
          doc: 'Number of active and rollback releases to retain.',
          default: d.DEPLOY_RETAIN,
        },
        drainTimeout: {
          ...deployCount,
          doc: 'Milliseconds for active work to finish. Inherits server.shutdown.timeout.',
          default: d.SHUTDOWN_TIMEOUT,
        },
        readiness: {
          type: 'object',
          keys: {
            timeout: {
              ...deployCount,
              doc: 'Milliseconds for candidate readiness and the timeout for each control operation.',
              default: d.DEPLOY_READINESS,
            },
            successes: {
              ...deployCount,
              doc: 'Consecutive successful application and backend probes before switching.',
              default: d.DEPLOY_SUCCESSES,
            },
          },
        },
      },
    },
  ],
}

export const configSpec: Spec = {
  type: 'object',
  keys: {
    adapter: { type: 'any', doc: 'Deployment adapter. Default: `fyrqo/adapters/bun`.' },
    plugins: {
      type: 'any',
      doc: 'Built-ins from `fyrqo/plugins` and custom plugins (`definePlugin()`). Custom hooks wrap layouts and routes in list order.',
    },
    backend: {
      type: 'object',
      doc: 'Which runtime serves the app, and which routes.',
      keys: {
        runtime: {
          type: 'enum',
          values: ['ts', 'rust'],
          doc: 'Chosen at build time; `--runtime` or `FYRQO_RUNTIME` override it.',
          default: d.RUNTIME,
        },
        routes: routeListsSpec,
        crate: str("Rust runtime: the app's server crate directory.", d.RUST_CRATE),
        cors: {
          type: 'union',
          of: [cors, { type: 'enum', values: [false] }],
          doc: 'Cross-origin access for browsers on other origins. Off unless set. Now the `cors()` plugin (`fyrqo/plugins`); works until 1.0.',
        },
      },
    },
    app: appSpec,
    server: serverSpec,
    resources: resourceSpec,
    deploy: deploymentSpec,
    rules: {
      type: 'record',
      of: routeRules,
      doc: "Route rules by path (`{ '/api/**': { rateLimit: { limit: 100, window: 60 }, cache: false } }`), in order: `cache`, `rateLimit`, `headers`, `cors`, `bodyLimit`, `timeout`, `revalidate`, `prerender`. A layout's, a route's and a method's `rules` go over them; the most specific wins per key, `null` turns one off. `**` is any depth. Both runtimes.",
    },
    headers: {
      type: 'record',
      of: {
        type: 'record',
        of: { type: 'union', of: [{ type: 'string' }, { type: 'enum', values: [null] }] },
      },
      doc: "Response headers by path (`{ '/*': { 'X-Robots-Tag': 'noindex' } }`; `null` removes one): the same as the `headers` of `rules`. A base path (`/docs` and what is under it), `*` for one segment, `**` for any number. Rules apply in order, after `security`, on every host and both runtimes.",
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
            template: str(
              'The card component (a default export taking `{ title, description, path, site, lang, width, height }`).',
              d.OG_TEMPLATE,
            ),
            site: str(
              "Origin the image URLs are made absolute with (`https://acme.dev`). Default: each page's canonical link.",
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
                  path: str('TTF, OTF or WOFF file (not WOFF2), or a package path.'),
                  name: str('Family name the card uses.'),
                  weight: { type: 'number', doc: 'Weight, 100 to 900.' },
                  style: { type: 'enum', values: ['normal', 'italic'], doc: 'Style.' },
                },
              },
              doc: 'Fonts the card uses. Default: Inter 400 and 700.',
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
      doc: 'Link preview images: a PNG card for every prerendered page from its title and description, and its `og:` and `twitter:` tags. `true` for the built-in card.',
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
                  },
                },
              ],
              doc: 'A service worker: build files cached for good, pages from the network with the last copy offline. Not registered in dev.',
              default: d.PWA_OFFLINE,
            },
            manifestPath: str('Where the manifest is served.', d.PWA_MANIFEST_PATH),
            serviceWorker: str('Where the service worker is served.', d.SERVICE_WORKER_PATH),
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
          "How a string `src` gets a srcset: `'none'`, `'vercel'`, `'netlify'`, or a URL template with `{src}`, `{w}` and `{q}`.",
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
          'Encoder workers (each holds its codecs in memory). Default: half the CPU cores.',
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
    security: {
      type: 'object',
      doc: 'Security headers. Each key is a header; `false` leaves it out. Now the `securityHeaders()` plugin (`fyrqo/plugins`); works until 1.0.',
      keys: {
        csp: {
          type: 'env',
          of: {
            type: 'union',
            of: [
              { type: 'boolean' },
              {
                type: 'record',
                of: {
                  type: 'union',
                  of: [
                    { type: 'array', of: { type: 'string' } },
                    { type: 'enum', values: [false] },
                  ],
                },
              },
            ],
          },
          doc: "`Content-Security-Policy`: `true` for a strict policy, or directives that change it (`{ 'img-src': [\"'self'\", 'https:'] }`, `false` drops one). The build adds the hashes of Fyrqo's inline scripts to `script-src`. Off by default; not sent in dev unless `{ dev: … }` asks.",
        },
        cspReportOnly: bool(
          'Send `Content-Security-Policy-Report-Only` instead, to try a policy first.',
          false,
        ),
        sri: bool(
          'Subresource Integrity: an `integrity` hash on every script and stylesheet the build wrote, and an import map with the hash of each module, so the browser refuses a file changed on a CDN or in transit.',
          false,
        ),
        cspNonce: bool(
          "A fresh nonce in `script-src` for every rendered page: on every script Fyrqo writes, and in `ctx.nonce` for the app's own (`<script nonce={…}>`). The hashes stay, so cached and prerendered pages still run.",
          false,
        ),
        hsts: {
          type: 'union',
          of: [
            { type: 'boolean' },
            {
              type: 'object',
              keys: {
                maxAge: num('Seconds.', d.HSTS_MAX_AGE),
                includeSubDomains: bool('Subdomains too.', d.HSTS_INCLUDE_SUBDOMAINS),
                preload: bool("Ask to be on the browsers' preload list.", d.HSTS_PRELOAD),
              },
            },
          ],
          doc: '`Strict-Transport-Security`. Off by default: browsers remember it, so turn it on once HTTPS is there to stay.',
          default: false,
        },
        frameOptions: {
          type: 'union',
          of: [{ type: 'boolean' }, { type: 'enum', values: ['DENY', 'SAMEORIGIN'] }],
          doc: '`X-Frame-Options` (and the CSP `frame-ancestors`). `true` is `SAMEORIGIN`.',
          default: false,
        },
        preset: {
          type: 'enum',
          values: ['strict'],
          doc: "`strict`: every option not set takes its strictest value: the CSP (with Trusted Types and `base-uri 'none'`), `frameOptions: 'DENY'`, COOP and CORP `same-origin`, `permissionsPolicy`, HSTS with preload, `nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `sri` and `report`. Set an option to change it.",
        },
        crossOriginResourcePolicy: {
          type: 'union',
          of: [
            { type: 'boolean' },
            { type: 'enum', values: ['same-origin', 'same-site', 'cross-origin'] },
          ],
          doc: '`Cross-Origin-Resource-Policy`. `true` is `same-origin`.',
          default: false,
        },
        crossOriginOpenerPolicy: {
          type: 'union',
          of: [
            { type: 'boolean' },
            { type: 'enum', values: ['same-origin', 'same-origin-allow-popups', 'unsafe-none'] },
          ],
          doc: '`Cross-Origin-Opener-Policy`. `true` is `same-origin`.',
          default: false,
        },
        permissionsPolicy: {
          type: 'union',
          of: [
            { type: 'boolean' },
            { type: 'record', of: { type: 'array', of: { type: 'string' } } },
          ],
          doc: '`Permissions-Policy`: features with the origins allowed (`{ camera: [] }`). `true` turns off camera, microphone, geolocation, payment, USB and topics.',
          default: false,
        },
        contentTypeOptions: {
          type: 'enum',
          values: ['nosniff', false],
          doc: "`X-Content-Type-Options`: `'nosniff'` sends it (as `preset: 'strict'` does).",
          default: false,
        },
        referrerPolicy: {
          type: 'union',
          of: [{ type: 'string' }, { type: 'enum', values: [false] }],
          doc: "`Referrer-Policy`: a policy sends it (as `preset: 'strict'` does).",
          default: false,
        },
        report: {
          type: 'union',
          of: [{ type: 'boolean' }, { type: 'string' }],
          doc: "Change reporting (PCI DSS 11.6.1): a response whose scripts or security headers differ from the build's inventory (`security/scripts.json`) is reported once per route and difference, to `securityReport` in `src/hooks.ts`, to this URL (a JSON `POST`), or else the console. `true`: the hook or the console. Never in dev; the strict preset turns it on.",
          default: false,
        },
        reportMaxEntries: whole(
          'With `report`: the differences one process remembers, each reported once. Past it none new are reported (said once), so memory stays bounded.',
          d.SECURITY_REPORT_MAX_ENTRIES,
          1,
        ),
        scripts: {
          type: 'record',
          of: { type: 'string' },
          doc: "Scripts of the app's own that pages may run, for the inventory: a URL (`https://js.example.com/v3`) or an inline script's `sha256-…` → why the page needs it.",
        },
      },
    },
    realtime: {
      type: 'object',
      doc: 'Realtime channels (`src/channels/<name>.ts`), the same on both runtimes.',
      keys: {
        heartbeat: num('Milliseconds between SSE keep-alive comments.', d.REALTIME_HEARTBEAT),
        maxMessageBytes: num('Largest accepted message, in bytes.', d.REALTIME_MAX_MESSAGE_BYTES),
        maxQueuedBytes: num(
          'Bytes of outgoing frames one connection may have waiting. A client further behind (a phone in a tunnel, a stalled tab) is disconnected and reconnects: it is not buffered without end.',
          d.REALTIME_MAX_QUEUED_BYTES,
        ),
        transports: {
          type: 'array',
          of: { type: 'enum', values: ['websocket', 'sse'] },
          doc: 'Transports offered (clients fall back from WebSocket to SSE).',
          default: d.REALTIME_TRANSPORTS,
        },
      },
    },
    data: {
      type: 'object',
      doc: '`ctx.kv`, `ctx.db`, `ctx.files` and the named stores: built-in drivers or a native factory such as `driver: { rust: "my_store::driver" }`. Supply TypeScript counterparts in `drivers` in your hooks module.',
      keys: {
        kv: kvStore,
        db: database,
        files: {
          type: 'object',
          doc: 'File store (`ctx.files`). Off unless set.',
          keys: {
            driver: {
              type: 'union',
              of: [{ type: 'enum', values: ['r2', 'fs'] }, rustFactory],
              doc: 'Where files live (`r2`: Cloudflare R2 on Workers; `fs`: a folder on servers).',
            },
            path: str('Folder of the `fs` store, relative to the root.', d.DATA_FILES_DIR),
            binding: str('R2 binding name (`r2`).'),
          },
        },
        kvs: {
          type: 'record',
          of: kvStore,
          doc: 'More key-value stores, by name: `ctx.kvs.<name>`. Your own drivers are `drivers` in `src/hooks.ts`.',
        },
        dbs: {
          type: 'record',
          of: database,
          doc: 'More SQL databases, by name: `ctx.dbs.<name>`.',
        },
      },
    },
    jobs: {
      type: 'object',
      doc: 'Background jobs and schedules (`src/jobs/<name>.ts`), the same on the TS and Rust runtimes.',
      keys: {
        dir: str('The folder of the jobs, in `srcDir`.', d.JOBS_DIR),
        driver: {
          type: 'enum',
          values: ['memory', 'database', 'cloudflare-queues'],
          doc: "Where queued jobs wait: `memory` (per process, lost on restart), `database` (a table in `ctx.db`, shared by every instance), `cloudflare-queues` (the Worker's own queue).",
          default: d.JOBS_DRIVER,
        },
        binding: str(
          '`cloudflare-queues`: the Workers binding of the queue producer.',
          d.JOBS_QUEUE_BINDING,
        ),
        queue: str(
          "`cloudflare-queues`: the queue's name, for the generated producer and consumer. Default: `<worker name>-jobs`.",
        ),
        poll: num('Milliseconds between two looks at the `database` queue.', d.JOBS_POLL),
        maxQueued: num('Jobs the `memory` driver holds before `send()` throws.', d.JOBS_MAX_QUEUED),
        maxFailed: num('Dead letters the `memory` driver keeps.', d.JOBS_MAX_FAILED),
        maxPayloadBytes: num('The largest payload, as JSON, in bytes.', d.JOBS_MAX_PAYLOAD_BYTES),
      },
    },
    rust: {
      type: 'object',
      doc: 'Building the Rust runtime (`--runtime rust`).',
      keys: {
        targetDir: str(
          'Cargo target dir, shared by projects so crates compile once.',
          d.RUST_TARGET_DIR,
        ),
        jobs: {
          type: 'number',
          doc: 'Parallel compile jobs. Default: half the CPU cores (keeps memory use low).',
        },
        release: bool('Optimized build (`cargo build --release`).', d.RUST_RELEASE),
        binary: str('Name of the server binary written to `dist/server`.', d.RUST_BINARY),
        genDir: str(
          'Where the generated crate is written, relative to the root. Default: `rust` in `workDir`.',
        ),
        fyrqo: {
          type: 'string',
          doc: 'Path to a local checkout of the `fyrqo` crates (instead of crates.io). Found automatically inside the Fyrqo repo.',
        },
      },
    },
    typescript: {
      type: 'object',
      doc: 'TypeScript checks.',
      keys: {
        tsconfig: str('The tsconfig to check.', d.TSCONFIG),
        strict: bool('Require a strict tsconfig.', true),
        require: {
          type: 'array',
          of: { type: 'string' },
          doc: 'Compiler options that must be true.',
          default: d.STRICT_OPTIONS,
        },
      },
    },
    portable: bool('Keep server-side TS translatable to Rust.', d.PORTABLE),
    create: {
      type: 'object',
      doc: 'Choices for project setup and code generation. They never filter a deployment.',
      keys: {
        types: {
          type: 'enum',
          values: [...TYPE_SOURCES],
          doc: 'Contract files, route-local schemas or plain handlers.',
        },
        schema: { type: 'enum', values: [...SCHEMAS], doc: 'Library for generated API schemas.' },
        apiDir: str(
          'Path below the routes folder for generated API routes. An empty string places them at the root.',
        ),
        contractsDir: str(
          'Folder for local contracts inside the source directory.',
          d.CONTRACTS_DIR,
        ),
        contractsPackage: str('Workspace member supplying shared contracts in its src directory.'),
        templates: {
          type: 'record',
          of: { type: 'string' },
          doc: 'Named templates for init. Values are local folders or HTTPS Git URLs.',
        },
      },
    },
    types: {
      type: 'object',
      doc: 'Repository type generation before sync and development. Production builds use existing files.',
      keys: {
        workspace: bool('Participate in `fyrqo sync --workspace`.', d.WORKSPACE_TYPES),
        generate: {
          type: 'array',
          of: { type: 'array', of: { type: 'string' } },
          doc: 'Ordered commands for `fyrqo sync` and `fyrqo dev`. Each array starts with an executable followed by literal arguments. Runs in the project root without a shell.',
        },
        inputs: {
          type: 'array',
          of: { type: 'string' },
          doc: 'Input files relative to the root. A change reruns the generators during development. Leave out generated outputs.',
        },
      },
    },
    clients: {
      type: 'record',
      doc: "Other services' APIs, by name, from their OpenAPI 3.x documents: `fyrqo sync` writes `.fyrqo/types/clients/<name>.d.ts`, which types `createClient<Clients['<name>']>()`.",
      of: {
        type: 'object',
        keys: {
          openapi: {
            type: 'string',
            doc: 'The document: a URL (fetched by `fyrqo sync` only, never by a build), a file (`./billing.json`, JSON or YAML) or a package (`@acme/billing-contract`, its `openapi.json`).',
          },
          cache: {
            type: 'string',
            doc: `Where \`fyrqo sync\` keeps the fetched copy of a URL's document, relative to the root: commit it, and builds read it offline. Default: \`${d.CLIENTS_DIR}/<name>.json\`.`,
          },
        },
      },
    },
    api: {
      type: 'object',
      doc: 'OpenAPI document and API reference page (both off unless enabled).',
      keys: {
        base: {
          type: 'string',
          doc: 'Serves every endpoint under this prefix without moving its folder (`/v1`). Pages stay where their folders put them.',
        },
        implements: {
          type: 'array',
          of: { type: 'string' },
          doc: 'Contract packages or local OpenAPI files checked at build time, even when the API document is private. A breaking change fails the build.',
        },
        validateResponses: perStage(
          { type: 'boolean' },
          "Check each endpoint's answer against the schema its `responses` declare for the status: a JSON body that doesn't match becomes a 500 problem naming the operation and the fields. Both runtimes.",
          { dev: d.API_VALIDATE_RESPONSES_DEV, production: d.API_VALIDATE_RESPONSES },
        ),
        security: {
          type: 'record',
          of: { type: 'object', keys: {}, open: true },
          doc: "Security schemes by name (OpenAPI Security Scheme objects): the document's `components.securitySchemes`, and the names `route({ security })` takes. With `securityCheck: 'enforce'`, such a route answers 401 with `WWW-Authenticate` when the credential is missing from where the scheme says; verifying it is the app's. Both runtimes.",
        },
        defaultSecurity: {
          type: 'array',
          of: { type: 'string' },
          doc: "The schemes of every endpoint whose `route()` names none (the document's `security`); `security: []` opens one. Both runtimes.",
        },
        securityCheck: {
          type: 'enum',
          values: ['enforce', 'document'],
          doc: "What a route's `security` does: `document` only puts the schemes in the document and the typed client, and checking the credential is the app's; `enforce` also answers 401 with `WWW-Authenticate` when the credential is missing. Both runtimes.",
          default: d.API_SECURITY_CHECK,
        },
        version: {
          type: 'object',
          doc: 'Versions picked by a request header as well as by path: the header names the folder an endpoint is answered from. Both runtimes.',
          keys: {
            header: { type: 'string', doc: 'The request header (`Api-Version`).' },
            path: str(
              "Where a version's endpoints are, below `base`; `{version}` is the header's value.",
              d.API_VERSION_PATH,
            ),
            default: { type: 'string', doc: 'The version of a request without the header.' },
          },
        },
        toJsonSchema: {
          type: 'any',
          doc: "A function that turns another library's schema into JSON Schema, for the document and the Rust runtime, when the library has no Standard JSON Schema of its own.",
        },
        webhooks: {
          type: 'record',
          doc: "The webhooks the app sends, by event name: the document's `webhooks`, each with its payload's schema. Sign deliveries with `sign()` from `fyrqo/server`.",
          of: {
            type: 'object',
            keys: {
              payload: {
                type: 'any',
                doc: "The JSON body's schema: `s.*`, JSON Schema, or another library's.",
              },
              summary: { type: 'string', doc: 'One line.' },
              description: { type: 'string', doc: 'Markdown.' },
              tags: { type: 'array', of: { type: 'string' }, doc: 'Tags.' },
              operationId: {
                type: 'string',
                doc: 'Default: the event name in camel case (`order.paid` → `orderPaid`).',
              },
              deprecated: { type: 'boolean', doc: 'Marked deprecated.' },
            },
          },
        },
        openapi: {
          type: 'object',
          doc: 'The OpenAPI 3.2 document. Use `openapi()` from `fyrqo/plugins`. This key works until 1.0.',
          keys: {
            enabled: perStage({ type: 'boolean' }, 'Generate the document.', d.OPENAPI_ENABLED),
            serve: perStage(
              { type: 'boolean' },
              'Serve it over HTTP (else only written at build time).',
              d.OPENAPI_SERVE,
            ),
            path: str('Where it is served.', d.OPENAPI_PATH),
            output: { type: 'string', doc: 'Also write it to this file at build time.' },
            info: {
              type: 'object',
              keys: {},
              open: true,
              doc: '`info` (title, version, description, contact, license). Default: package.json.',
            },
            servers: {
              type: 'array',
              of: { type: 'object', keys: {}, open: true },
              doc: '`servers`.',
            },
            security: {
              type: 'record',
              of: { type: 'object', keys: {}, open: true },
              doc: '`components.securitySchemes`.',
            },
            include: {
              type: 'array',
              of: { type: 'string' },
              doc: 'Path globs or tags to include.',
            },
            exclude: {
              type: 'array',
              of: { type: 'string' },
              doc: 'Path globs or tags to leave out.',
            },
          },
        },
        docs: {
          type: 'object',
          doc: 'The API reference page. Use `apiDocs()` from `fyrqo/plugins`. This key works until 1.0.',
          keys: {
            enabled: perStage({ type: 'boolean' }, 'Serve the page.', d.API_DOCS_ENABLED),
            path: str('Where it is served.', d.API_DOCS_PATH),
            title: { type: 'string', doc: 'Page title. Default: `info.title`.' },
            logo: { type: 'string', doc: 'Logo URL.' },
            favicon: { type: 'string', doc: 'Favicon URL.' },
            tryIt: perStage({ type: 'boolean' }, 'The "Try it" panel.', d.API_DOCS_TRY_IT),
            codeSamples: {
              type: 'array',
              of: { type: 'enum', values: ['curl', 'fetch', 'client'] },
              doc: 'Code samples per operation, in this order.',
              default: d.API_DOCS_CODE_SAMPLES,
            },
            groups: {
              type: 'enum',
              values: ['folders', 'tags', 'paths'],
              doc: "How operations that name no group (`route({ group })`, `export const docs`) are grouped: by route folder, or by tag (OpenAPI 3.2 `parent` nests tags). `'paths'` is `'folders'`.",
              default: d.API_DOCS_GROUPS,
            },
            theme: {
              type: 'object',
              doc: 'How the page looks.',
              keys: {
                mode: {
                  type: 'enum',
                  values: ['system', 'light', 'dark'],
                  doc: '`system` follows the OS, with a toggle; `light` or `dark` fixes it.',
                },
                accent: { type: 'string', doc: 'Accent color (any CSS color).' },
                stylesheet: {
                  type: 'string',
                  doc: 'A stylesheet URL linked after the page CSS (a Prismora theme, your brand).',
                },
                css: { type: 'string', doc: 'CSS inlined after the page CSS.' },
              },
            },
            clients: {
              type: 'array',
              of: { type: 'string' },
              doc: 'Names in `clients` whose documents get a reference page too, at `<path>/<name>`, with a service switcher on every page.',
            },
            staticExport: {
              type: 'object',
              doc: 'Write the page as static HTML at build time.',
              keys: {
                enabled: { type: 'boolean', doc: 'Write it.' },
                out: str('File, relative to the output directory.', d.API_DOCS_STATIC_OUT),
              },
            },
          },
        },
      },
    },
    deps: {
      type: 'object',
      doc: '`fyrqo add`: npm packages and their Rust equivalents.',
      keys: {
        map: {
          type: 'record',
          doc: 'npm name → `{ crate?, builtin?, note? }`, merged over the built-in map.',
          of: {
            type: 'object',
            keys: {
              crate: { type: 'string', doc: 'Rust crate name.' },
              builtin: { type: 'string', doc: 'A Fyrqo built-in that covers it.' },
              note: { type: 'string', doc: 'What to use from it.' },
            },
          },
        },
      },
    },
    i18n: {
      type: 'object',
      doc: "Translation (RFC 0007): text is extracted from the code into `.po` catalogs and rendered in the request's locale. Off unless set.",
      keys: {
        source: str('The language the code is written in (BCP 47). Required.'),
        locales: {
          type: 'array',
          of: { type: 'string' },
          doc: 'Every locale, the source included (BCP 47). Required.',
        },
        routing: {
          type: 'enum',
          values: ['prefix', 'prefix-except-source', 'domain', 'query', 'none'],
          doc: 'Where the locale lives in the address: `/es/pricing`, `/pricing` for the source and `/es/pricing` for others, a domain per locale, `?lang=es`, or nowhere (cookie and `Accept-Language`).',
          default: d.I18N_ROUTING,
        },
        domains: {
          type: 'record',
          of: { type: 'string' },
          doc: '`domain` routing: host → locale (`{ "acme.es": "es" }`).',
        },
        queryParam: str('`query` routing: the parameter naming the locale.', d.I18N_QUERY_PARAM),
        unlocalized: {
          type: 'array',
          of: { type: 'string' },
          doc: 'Path prefixes links never localize, besides the folders that hold endpoints only (found by the build) and `/_fyrqo`.',
          default: [],
        },
        detect: {
          type: 'array',
          of: { type: 'enum', values: ['url', 'cookie', 'header', 'country'] },
          doc: 'How a request whose URL names no locale is matched, in order. A URL that names one always wins.',
          default: d.I18N_DETECT,
        },
        cookie: {
          type: 'union',
          of: [
            { type: 'enum', values: [false] },
            {
              type: 'object',
              keys: {
                name: str('Cookie name.', d.I18N_COOKIE),
                maxAge: num('Seconds the choice is kept.', d.I18N_COOKIE_MAX_AGE),
              },
            },
          ],
          doc: "The cookie that keeps the reader's choice (set only when they pick one), or `false` for none.",
        },
        metadata: {
          type: 'record',
          doc: 'Locale overrides for the picker, writing system, number/date formatting, plural rules, Open Graph and hreflang.',
          of: {
            type: 'object',
            keys: {
              name: str('Display name.'),
              dir: { type: 'enum', values: ['ltr', 'rtl'] },
              script: str('Four-letter script code.'),
              formatLocale: str('Locale used for formatting.'),
              pluralLocale: str('Locale used for CLDR plural categories.'),
              og: str('Open Graph locale.'),
              hreflang: str('Language of an alternate link.'),
            },
          },
        },
        aliases: {
          type: 'record',
          of: { type: 'string' },
          doc: 'Browser language tag to configured locale after exact matches.',
        },
        countries: {
          type: 'record',
          of: { type: 'string' },
          doc: 'Trusted host country (two letters) to locale, used only with country in detect.',
        },
        crossScript: bool('Allow automatic matching across scripts.', d.I18N_CROSS_SCRIPT),
        edge: bool(
          'Write an optional static edge worker next to the locale manifest.',
          d.I18N_EDGE,
        ),
        pages: {
          type: 'record',
          doc: 'First matching neutral path rule. locales selects output languages. index and alternates control annotations independently.',
          of: {
            type: 'object',
            keys: {
              locales: { type: 'array', of: { type: 'string' } },
              index: { type: 'boolean' },
              alternates: { type: 'boolean' },
            },
          },
        },
        ai: {
          type: 'object',
          doc: 'Optional drafting. Only an explicit i18n translate or pull command contacts a provider or store.',
          keys: {
            include: {
              type: 'array',
              of: { type: 'string' },
              doc: 'Required source file allowlist for provider requests.',
            },
            provider: {
              type: 'union',
              of: [
                { type: 'function' },
                {
                  type: 'object',
                  keys: {
                    command: {
                      type: 'array',
                      of: { type: 'string' },
                      doc: 'Executable and arguments. Reads a JSON batch on stdin and writes translations to stdout.',
                    },
                  },
                },
                {
                  type: 'object',
                  keys: {
                    endpoint: str('HTTPS batch endpoint.'),
                    tokenEnv: str('Name of a private token environment variable.'),
                  },
                },
              ],
              doc: 'Function, executable and literal arguments, or HTTPS batch endpoint.',
            },
            store: {
              type: 'object',
              keys: {
                get: {
                  type: 'function',
                  doc: 'Read one staged translation by locale and catalog key.',
                },
                set: {
                  type: 'function',
                  doc: 'Stage a translation from an external application. The pull command only reads.',
                },
                pending: { type: 'function', doc: 'List pending keys for the requested locale.' },
              },
              doc: 'Optional review store for i18n pull.',
            },
            batch: {
              type: 'object',
              keys: {
                maxMessages: whole('Messages per batch.', d.I18N_BATCH, 1),
                maxTokens: whole('Estimated tokens per batch.', d.I18N_BATCH_TOKENS, 1),
              },
            },
            timeoutMs: whole('Provider timeout per attempt.', d.I18N_TIMEOUT_MS, 1),
            retries: whole('Retries after a provider error.', d.I18N_RETRIES, 0),
            costPerMillion: {
              type: 'number',
              min: 0,
              doc: 'Optional blended price per million tokens for cost estimates.',
            },
            glossary: {
              type: 'record',
              of: { type: 'union', of: [{ type: 'string' }, { type: 'enum', values: [false] }] },
              doc: 'Terms to keep unchanged (false) or translate exactly.',
            },
            instructions: str('Style notes sent with each batch.'),
          },
        },
        authored: {
          type: 'array',
          of: { type: 'string' },
          doc: 'Locales written by people, never machine-translated.',
        },
        from: {
          type: 'record',
          of: { type: 'string' },
          doc: 'The language each locale is translated from (`{ "pt-BR": "pt" }`). Default: `source`.',
        },
        sourceByPath: {
          type: 'record',
          of: { type: 'string' },
          doc: 'Glob → source language, for code written in another language (`{ "src/routes/(de)/**": "de" }`).',
        },
        ship: {
          type: 'enum',
          values: ['all', 'approved'],
          doc: '`approved`: machine translations (`ai`) show the fallback until a person approves them.',
          default: d.I18N_SHIP,
        },
        fallback: {
          type: 'record',
          of: { type: 'string' },
          doc: 'Locale → the locale it falls back to (`{ "pt-BR": "pt" }`); region → language is implicit; then the source.',
        },
        missing: {
          type: 'enum',
          values: ['source', 'fallback', 'key', 'error'],
          doc: 'What an untranslated message shows: the source, the fallback chain, `[msgid]` (dev only), or a build error.',
          default: d.I18N_MISSING,
        },
        fuzzy: {
          type: 'enum',
          values: ['source', 'show'],
          doc: 'Whether `fuzzy` translations (made for an older source text) are shown.',
          default: d.I18N_FUZZY,
        },
        fuzzyMatch: num(
          'How alike an old and a new source text must be (0 to 1) for `fyrqo i18n extract` to keep the old translation, marked `fuzzy`. `1` never carries one over.',
          d.I18N_FUZZY_MATCH,
        ),
        dir: str('Where catalogs live.', d.I18N_DIR),
        format: {
          type: 'enum',
          values: ['po', 'json'],
          doc: 'Catalog file format.',
          default: d.I18N_FORMAT,
        },
        attributes: {
          type: 'array',
          of: { type: 'string' },
          doc: 'Attributes to extract besides the built-in list.',
        },
        manifests: {
          type: 'array',
          of: { type: 'string' },
          doc: 'Custom Elements Manifest paths. Only translatable string attributes of the named tag are added.',
        },
        protect: {
          type: 'function',
          doc: 'Build-only token extractor. Each translation must preserve these strings and their counts.',
        },
        content: {
          type: 'array',
          of: {
            type: 'object',
            keys: {
              include: str('Project-relative document glob.'),
              fields: { type: 'array', of: { type: 'string' } },
              routes: {
                type: 'array',
                of: { type: 'string' },
                doc: 'Neutral page patterns that use these fields.',
              },
              extract: { type: 'function' },
            },
          },
          doc: 'Text fields to extract from JSON and Markdown, or from a build-only extractor.',
        },
        scripts: {
          type: 'array',
          of: { type: 'string' },
          doc: 'Globs enabling TS and JS source extraction and the script heuristic in render functions.',
        },
        translatePaths: bool(
          'Translated route segments (`/es/precios`). Not available yet.',
          d.I18N_TRANSLATE_PATHS,
        ),
        switch: {
          type: 'enum',
          values: ['swap', 'reload'],
          doc: '`setLocale()`: swap the page in place, or load it.',
          default: d.I18N_SWITCH,
        },
        site: str(
          "Absolute origin for alternate, canonical and sitemap URLs (`https://acme.dev`). Default: the request's; prerendered pages without it get root-relative links.",
        ),
        crawlers: {
          type: 'array',
          of: { type: 'string' },
          doc: 'User agents never redirected by `Accept-Language`, as parts of the `User-Agent` (any case): crawlers index every locale from its own URL. Replaces the built-in list. A client that sends no `Accept-Language` is never redirected either way.',
          default: d.I18N_CRAWLERS,
        },
        redirectStatus: num(
          'Status of the redirect from `/` (or an unprefixed page with `prefix` routing) to the detected locale: `301`, `302`, `303`, `307` or `308`.',
          d.I18N_REDIRECT_STATUS,
        ),
      },
    },
    preferences: {
      type: 'object',
      doc: 'Reader preferences declared with `preference()` from `fyrqo/store`: where they are kept.',
      keys: {
        cookie: str('The one cookie every preference is kept in.', d.PREFERENCES_COOKIE),
        maxAge: num('Seconds the cookie is kept.', d.PREFERENCES_MAX_AGE),
        storageKey: str(
          '`localStorage` key the preferences are mirrored to, for static hosting. Two apps on one origin need a key each.',
          d.PREFERENCES_STORAGE_KEY,
        ),
        guardTimeout: num(
          "Milliseconds a prerendered page stays hidden at most while the head script swaps it for the reader's locale.",
          d.PREFERENCES_GUARD_TIMEOUT,
        ),
      },
    },
    routes: {
      type: 'object',
      doc: 'Typed routes: `.fyrqo/types/routes.d.ts`, route id checks, `search` params.',
      keys: {
        types: bool(
          'Write `.fyrqo/types/routes.d.ts` (and `.fyrqo/rust/routes.rs` with a crate).',
          d.ROUTE_TYPES,
        ),
        checkIds: {
          type: 'enum',
          values: ['error', 'warn', false],
          doc: "`PageProps<'/x'>`, `LayoutProps<'/x'>` or `RequestContext<'/x'>` in a route file naming another route: fail the build, warn, or `false`.",
          default: d.ROUTE_ID_CHECK,
        },
        invalidSearch: {
          type: 'enum',
          values: ['defaults', '400'],
          doc: "A query string that fails the route's `search` schema: drop the bad keys and apply defaults, or answer 400.",
          default: d.INVALID_SEARCH,
        },
      },
    },
    env: envSpec,
    serverOnly: {
      type: 'object',
      doc: 'Server-only modules: the build fails, with the import chain, when island code reaches one.',
      keys: {
        dirs: {
          type: 'array',
          of: { type: 'string' },
          doc: 'Folders (relative to the project root) whose modules are server-only, besides `*.server.ts` files and modules that import `fyrqo/server-only`.',
          default: [`${d.SRC_DIR}/${d.SERVER_ONLY_DIR}`],
        },
      },
    },
    srcDir: str('Source directory.', d.SRC_DIR),
    routesDir: str('The folder of the route files, in `srcDir`.', d.ROUTES_DIR),
    channelsDir: str('The folder of the realtime channels, in `srcDir`.', d.CHANNELS_DIR),
    hooksFile: str(
      'The middleware module in `srcDir`, without its extension (`.ts` or `.js`).',
      d.HOOKS_FILE,
    ),
    workDir: str(
      "Fyrqo's work folder: generated types (`types/`), generated Rust, caches and the dev server's files. Git-ignored. Change it together with the `include` of your tsconfig.",
      d.WORK_DIR,
    ),
    outDir: str(
      'Build output directory, emptied by each build: a folder of its own, not the project or a folder holding srcDir, publicDir, the Rust crate or anything else the build reads. Symlinks are followed before it is judged.',
      d.OUT_DIR,
    ),
    publicDir: str('Files copied to the output as-is.', d.PUBLIC_DIR),
    assetsPrefix: str(
      'URL prefix of the files the build writes (island code, CSS, fonts, images, catalog chunks), and their folder in the client output. Starts and ends with `/`.',
      d.ASSETS_PREFIX,
    ),
    inlineCssLimit: num(
      'Inline CSS up to this many bytes in `<head>`. A CSP that requires style hashes keeps per-route CSS linked.',
      d.INLINE_CSS_LIMIT,
    ),
    cssAssetInlineLimit: num(
      'Fonts and raster images referenced from CSS under this many bytes stay inline. SVG data URLs stay inline at any size.',
      d.CSS_ASSET_INLINE_LIMIT,
    ),
    fontPreloads: num('Latin font files preloaded from CSS.', d.FONT_PRELOADS),
    css: {
      type: 'object',
      doc: 'How `fyrqo build` writes the stylesheets. The dev server always writes one, unminified.',
      keys: {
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
          'With `split`: warn when two files that style the same selector reach a page in another order than one stylesheet had them.',
          d.CSS_WARN_CONFLICTS,
        ),
        transpile: bool(
          '`false` keeps modern CSS syntax. `true` asks Bun to target Chrome 80 and Safari 14. Available transforms depend on the Bun version. See the styling guide for fallbacks.',
          d.CSS_TRANSPILE,
        ),
        minify: bool(
          'Drop comments and spare whitespace from production stylesheets.',
          d.CSS_MINIFY,
        ),
      },
    },
    budgets: {
      type: 'object',
      doc: 'Size budgets enforced by `fyrqo build`.',
      keys: {
        clientJs: num(
          'Brotli KB for all island JS together (every page and shared chunk).',
          d.BUDGET_CLIENT_JS,
        ),
        css: num(
          'Brotli KB for the CSS one page loads: the stylesheet, or with `css.split` the shared sheet plus the largest total for a single route.',
          d.BUDGET_CSS,
        ),
      },
    },
    sourcemap: {
      type: 'union',
      of: [{ type: 'boolean' }, { type: 'enum', values: ['hidden'] }],
      doc: "Source maps of a production build: `'hidden'` writes them to `dist/sourcemaps/`, never served or linked, for an error reporter; `true` puts them next to the files, linked. The dev server always has them.",
      default: d.SOURCEMAP,
    },
    sbom: bool(
      "Write the app's SBOM (CycloneDX JSON) to `dist/sbom.cdx.json`: its npm packages as installed, the ones bundled into the browser build (marked `fyrqo:bundle: client`), and the crates of the Rust server binary. `fyrqo build --sbom` turns it on for one build.",
      d.SBOM,
    ),
    navigation: { ...navigation, doc: 'Same as `app.navigation`.' },
    port: num('Dev server port; preview uses the next one.', d.DEV_PORT),
    portAttempts: num('Ports dev/preview try when the port is taken.', d.PORT_ATTEMPTS),
    defaultService: str(
      'Named app that dev, preview and build select without arguments. An explicit name or --all wins.',
    ),
    services: {
      type: 'record',
      doc: 'Named apps in one repository. Each inherits root settings and can override app options directly, including `routes`, `backend.cors`, `plugins`, `i18n` and `adapter`. A `defineService()` start file is optional. `fyrqo build` writes `dist/<name>/` for each (`fyrqo build <name>` one), `fyrqo dev` runs them all, `fyrqo start <name>` runs a built one. Off unless set: the app is one service.',
      of: {
        type: 'object',
        keys: {
          inherit: {
            type: 'union',
            doc: 'Inherit project app settings unless disabled for all or selected groups.',
            of: [
              { type: 'enum', values: [false] },
              { type: 'record', of: { type: 'enum', values: [false] } },
            ],
          },
          excludePlugins: {
            type: 'array',
            of: { type: 'string' },
            doc: 'Omit these inherited plugin names.',
          },
          entry: str(
            "The start file, from the root (`services/billing/server.ts`). Its folder is the service's `srcDir`: its `routes`, `hooks.ts`, `channels` and `jobs` are found there.",
          ),
          port: num("The production server's port. `--port` and `PORT` win at deploy time."),
          host: str("The production server's interface. `--host` and `HOST` win at deploy time."),
          tls: { ...tlsSpec, doc: 'HTTPS for this service, as `server.tls` takes it.' },
          runtime: {
            type: 'enum',
            values: ['ts', 'rust'],
            doc: 'The runtime this service is built for. `--runtime` and `FYRQO_RUNTIME` win.',
          },
          routes: {
            ...routeListsSpec,
            doc: 'Which of its routes this service serves, as `backend.routes`.',
          },
          env: {
            ...envSpec,
            doc: 'The variables this service reads and needs, as `env`: declarations inherit by name.',
          },
          hosts: {
            type: 'array',
            of: { type: 'string' },
            doc: '`fyrqo dev` on one port: a request whose `Host` is one of these goes to this service, whatever its path.',
          },
          isolation: {
            type: 'enum',
            values: ['error', 'warn', 'off'],
            doc: "This service's isolation check, over `isolation`.",
          },
        },
      },
    },
    isolation: {
      type: 'enum',
      values: ['error', 'warn', 'off'],
      doc: "With `services`: a service's runtime import of another service's code (its routes, hooks, channels, jobs, start file or own folder), found in its server build with the import chain. Types (`import type`) and shared code are fine. `'error'` fails the build, `'off'` never checks.",
      default: d.SERVICE_ISOLATION,
    },
    dev: {
      type: 'object',
      doc: '`fyrqo dev` with `services`.',
      keys: {
        servicePorts: bool(
          'Each service on a port of its own (its `port`, else the next free one after the dev port), instead of all on the dev port, each under `/<name>` (or by its `hosts`).',
          d.DEV_SERVICE_PORTS,
        ),
      },
    },
  },
}

// Derive the named app surface from the same schema as a single app. Keep the deployment
// shorthands and never recurse into services or expose repository-only output options.
if (configSpec.type === 'object') {
  const services = configSpec.keys.services
  if (services?.type === 'record' && services.of.type === 'object') {
    const named = services.of.keys
    const global = new Set([
      'services',
      'defaultService',
      'dev',
      'types',
      'outDir',
      'workDir',
      'portAttempts',
    ])
    const groups: Record<string, Spec> = {}
    for (const key of Object.keys(configSpec.keys))
      if (!global.has(key) && !['srcDir', 'port', 'isolation'].includes(key))
        groups[key] = { type: 'enum', values: [false] }
    if (named.inherit?.type === 'union') named.inherit.of[1] = { type: 'object', keys: groups }
    for (const [key, spec] of Object.entries(configSpec.keys)) {
      if (global.has(key) || Object.hasOwn(named, key)) continue
      named[key] =
        key === 'i18n' ? { type: 'union', of: [spec, { type: 'enum', values: [false] }] } : spec
    }
  }
}
