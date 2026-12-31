import type { Spec } from '#config'
import * as d from '#config/all-defaults'
import { bool, num, str, whole } from './schema-fields.ts'

/** A path in a rule: a base path, or `{ path, exact: true }` for that path alone. */
export const pathRule: Spec = {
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

export const cors: Spec = {
  type: 'object',
  doc: 'Cross-origin access for browsers on other origins (a frontend served elsewhere). Off unless set.',
  keys: {
    origins: {
      type: 'array',
      of: { type: 'string' },
      doc: 'Allowed origins, e.g. `["https://app.example.com"]`, or `["*"]` for any (never with credentials).',
    },
    originsEnv: str(
      'Name of a variable of the host, e.g. `APP_ORIGINS`: when it is set, its origins (separated by commas or spaces) take the place of `origins`.',
    ),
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

/**
 * The keys of a route rule (RFC 0019 §7), as `rules` in the config takes them. Any other key is a plugin's (RFC 0031):
 * `pathRules` refuses one that names no plugin of the list.
 */
export const routeRules: Spec = {
  type: 'object',
  open: true,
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
          ipv6Prefix: whole(
            'How many bits of an IPv6 address are one client.',
            d.RATE_LIMIT_IPV6_PREFIX,
            0,
          ),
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
              query: { type: 'array', of: { type: 'string' } },
            },
          },
        ],
      },
      'Keep the answers in the response cache and refresh them: seconds, or `{ after, every, stale, tags, query }`.',
    ),
    prerender: orNull({ type: 'boolean' }, 'Render the pages once, at build time.'),
  },
}

export const navigation: Spec = {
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
        loadingAfter: num(
          'Milliseconds before a `+loading` page takes the place of the page on screen.',
          d.NAV_LOADING_AFTER,
        ),
        prefetchMaxEntries: whole(
          'Maximum pages to prefetch at once, including requests in flight. Zero disables prefetch.',
          d.NAV_PREFETCH_MAX_ENTRIES,
          0,
        ),
        prefetchMaxBytes: whole(
          'Maximum retained HTML in bytes, two per character. Zero disables prefetch.',
          d.NAV_PREFETCH_MAX_BYTES,
          0,
        ),
        prefetchTtl: num('Milliseconds a prefetched page stays fresh.', d.NAV_PREFETCH_TTL),
        fetchTimeout: whole(
          'Milliseconds without response headers or an HTML chunk before a navigation times out. Zero disables this deadline. A posted form has none unless you set one.',
          d.NAV_FETCH_TIMEOUT,
          0,
        ),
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
    site: str(
      'Where the site runs (`https://acme.dev`). Each page gets its canonical link from it, unless its `head` has one, and the build writes a `sitemap.xml` of the prerendered pages. Also the default of `i18n.site` and `og.site`.',
    ),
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
        sharedPreloadBytes: whole(
          'Extra raw bytes per page for preloading static JavaScript shared by at least two `client:load` modules or the active router and a load module. Requires `preload`. Zero disables extra hints.',
          d.ISLAND_SHARED_PRELOAD_BYTES,
          0,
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
          ipv6Prefix: whole(
            'How many bits of an IPv6 address are one client: a home or a server usually has a whole /64. `128` counts each address on its own.',
            d.RATE_LIMIT_IPV6_PREFIX,
            0,
          ),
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
                  doc: 'A store of your own, in `fyrqo dev` and in a handler you make: reads a copy by its key. The built server gets these options as JSON, without functions.',
                },
                set: { type: 'function', doc: 'The same store: writes a copy.' },
                delete: {
                  type: 'function',
                  doc: 'The same store: removes a copy.',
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
