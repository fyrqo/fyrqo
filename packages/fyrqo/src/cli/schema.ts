import type { Spec } from '#config'
import * as d from '#config/all-defaults'
import { SCHEMAS, TYPE_SOURCES } from './create-options.ts'
import { SYSTEMS } from './languages/systems.ts'
import { resourceSpec } from './resource-options.ts'
import { RUNTIMES } from './runtimes.ts'
import { apiOptions } from './schema-api.ts'
import { appSpec, cors, navigation, routeRules } from './schema-app.ts'
import { bool, num, str, whole } from './schema-fields.ts'
import { i18nOptions } from './schema-i18n.ts'
import { duorynSpec, rustSpec } from './schema-languages.ts'
import { cssOptions, mediaOptions } from './schema-media.ts'
import { envSpec, routeListsSpec, serverSpec, tlsSpec } from './schema-server.ts'

export { appSpec, serverSpec }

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
    path: str('SQLite file, from the folder the server is started in.', d.SQLITE_PATH),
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
    path: str('SQLite file, from the folder the server is started in.', d.SQLITE_PATH),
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
          values: RUNTIMES,
          doc: 'Chosen at build time; `--runtime` or `FYRQO_RUNTIME` override it.',
          default: d.RUNTIME,
        },
        system: {
          type: 'enum',
          values: SYSTEMS,
          doc: 'The system the server runs on, when the build runs on another one. It decides how `.duo` files and Rust code are built. `--system` overrides it. Linux without `-musl` has glibc.',
        },
        routes: routeListsSpec,
        crate: str("Rust runtime: the app's server crate directory.", d.RUST_CRATE),
        javascript: {
          type: 'enum',
          values: ['beside', 'refuse'],
          doc: "Rust and Duoryn runtimes: what happens to code that can't be compiled, such as a call of an npm package. `beside`: it stays JavaScript, which Bun runs beside the server, and the build lists it. `refuse`: the build stops there.",
          default: d.BACKEND_JAVASCRIPT,
        },
        processes: {
          type: 'union',
          of: [{ type: 'enum', values: ['auto'] }, whole('', undefined, 1)],
          doc: "Rust runtime: how many processes of Bun beside the server run the code that stays JavaScript. `'auto'`: one, and one more each time that those that run are busy with computing, up to the processors the server uses (one alone when `duoryn.processes` limits a program that both call). A call goes to the one with the fewest at work. Each has the modules of the app, and what they keep, for itself: set `1` when a module keeps something that all visitors share.",
          default: d.BACKEND_PROCESSES,
        },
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
    ...mediaOptions,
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
          doc: "`Content-Security-Policy`: `true` for a strict policy, or directives that change it (`{ 'img-src': [\"'self'\", 'https:'] }`, `false` drops one). The build adds the hashes of Fyrqo's inline scripts to `script-src`. Off by default. In dev it only reports what it would refuse, unless `{ dev: … }` asks for it there.",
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
          'Bytes one connection may have waiting, each way: frames its client has not read (a phone in a tunnel, a stalled tab), and messages its handlers have not got to. Above it the connection is closed and the client reconnects (the Rust server reads the next message later instead): nothing is buffered without end.',
          d.REALTIME_MAX_QUEUED_BYTES,
        ),
        transports: {
          type: 'array',
          of: { type: 'enum', values: ['websocket', 'sse', 'webtransport'] },
          doc: 'Transports offered. WebTransport requires an explicit client and host stream. Automatic clients use WebSocket then SSE.',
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
            path: str(
              'Folder of the `fs` store, from the folder the server is started in.',
              d.DATA_FILES_DIR,
            ),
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
    rust: rustSpec,
    duoryn: duorynSpec,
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
    portable: bool('Check server code for Rust compatibility. Always enabled on Rust.', d.PORTABLE),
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
    elements: {
      type: 'record',
      doc: 'Register custom elements on pages where their tags appear. Give a module path or an object with load and when. Relative imports start at the project root.',
      of: {
        type: 'union',
        of: [
          { type: 'string' },
          { type: 'function' },
          {
            type: 'object',
            keys: {
              load: {
                type: 'union',
                of: [{ type: 'string' }, { type: 'function' }],
                doc: 'A browser module or a literal dynamic import.',
              },
              when: {
                type: 'enum',
                values: ['visible', 'idle', 'load'],
                default: d.ELEMENT_WHEN,
                doc: 'When to define the first matching element.',
              },
            },
          },
        ],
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
    ...apiOptions,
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
    ...i18nOptions,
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
      'Build output directory. Each build that succeeds replaces everything in it: a folder of its own, not the project or a folder holding srcDir, publicDir, the Rust crate or anything else the build reads. Symlinks are followed before it is judged.',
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
    css: cssOptions,
    budgets: {
      type: 'object',
      doc: 'Size budgets enforced by `fyrqo build`.',
      keys: {
        pageJs: {
          type: 'number',
          min: 0,
          doc: 'Reachable JS for any page in Brotli KiB, including dynamic imports.',
        },
        routes: {
          type: 'record',
          doc: 'Override by page route pattern. Phase budgets require prerendered HTML. Values are Brotli KiB.',
          of: {
            type: 'object',
            keys: {
              pageJs: { type: 'number', min: 0, doc: 'All reachable JS.' },
              initial: { type: 'number', min: 0, doc: 'Router, immediate and load scripts.' },
              deferred: { type: 'number', min: 0, doc: 'Idle and visible scripts.' },
              interaction: { type: 'number', min: 0, doc: 'Interaction scripts.' },
              dynamic: { type: 'number', min: 0, doc: 'Further dynamic imports.' },
              css: { type: 'number', min: 0, doc: 'Shared and route CSS.' },
            },
          },
        },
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
          port: num(
            "The production server's port. Started alone, `--port` and `PORT` win. Without it: `server.port`, or 3000, and for apps started together the next free one from there.",
          ),
          host: str("The production server's interface. `--host` and `HOST` win at deploy time."),
          tls: { ...tlsSpec, doc: 'HTTPS for this service, as `server.tls` takes it.' },
          runtime: {
            type: 'enum',
            values: RUNTIMES,
            doc: 'The runtime this service is built for. `--runtime` and `FYRQO_RUNTIME` win.',
          },
          system: {
            type: 'enum',
            values: SYSTEMS,
            doc: 'The system this service runs on, as `backend.system`. `--system` wins.',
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
          into: str(
            "Another app of `services` whose address this one shares, both with `staticAdapter()`. This one's pages have a folder of their own (`/admin`), and `fyrqo build` puts them into the other's build, with their header rules and 404 page.",
          ),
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
      doc: '`fyrqo dev`.',
      keys: {
        hosts: {
          type: 'array',
          of: { type: 'string' },
          doc: "Host names that the dev server answers for, such as `['app.test']` behind a proxy, or `['.example.com']` for a name and its subdomains. Always allowed: `localhost`, `*.localhost`, IP addresses, the name of this machine (also as `<name>.local`), the `hosts` of a service, the domains of `i18n` and its `site`.",
        },
        servicePorts: bool(
          'With `services`: each service on a port of its own (its `port`, else the next free one after the dev port), instead of all on the dev port, each under `/<name>` (or by its `hosts`).',
          d.DEV_SERVICE_PORTS,
        ),
        targets: {
          type: 'array',
          of: { type: 'enum', values: [...d.DEV_TARGETS] },
          doc: 'The compiled targets that the app is checked for after each build, whatever it runs on. The terminal says what would stay JavaScript there. `[]` checks none.',
          default: [...d.DEV_TARGETS],
        },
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
    // A form takes what a named app takes, but the source: that is what the forms of an app share.
    const form: Record<string, Spec> = { ...named }
    for (const key of ['entry', 'srcDir', 'into']) delete form[key]
    const forms = (doc: string): Spec => ({
      type: 'record',
      doc,
      of: { type: 'object', keys: form },
    })
    named.forms = forms(
      'The forms this app is built in, as `forms`: each is built as `<name>-<form>`.',
    )
    configSpec.keys.forms = forms(
      "The forms the app is built in, by name: `{ web: {}, desktop: { adapter: tauri() } }`. Each takes the options of a named app over the app's own, and is one: `fyrqo build` writes `dist/<form>/` for each. In a project with `services`, write it in the app that has these forms.",
    )
  }
}
