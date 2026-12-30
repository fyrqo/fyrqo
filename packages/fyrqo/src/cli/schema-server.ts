import type { Spec } from '#config'
import * as d from '#config/all-defaults'
import { pathRule } from './schema-app.ts'
import { bool, num, str, whole } from './schema-fields.ts'

export const perStage = (of: Spec, doc: string, def?: unknown): Spec => ({
  type: 'env',
  of,
  doc,
  default: def,
})

/** HTTPS (`server.tls`, and a service's `tls`). */
export const tlsSpec: Spec = {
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
export const routeListsSpec: Spec = {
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
export const envSpec: Spec = {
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
  doc: 'The production server. Flags (`--port`, `--host`, `--workers`, `--jobs`) and `PORT` / `HOST` / `FYRQO_WORKERS` / `FYRQO_JOBS` override it.',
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
      'The part of the CPU and of the memory that stays free for what already runs, of the machine or the container: above `1 - reserve`, new requests wait in `queue` and running ones go on. Health and readiness are answered at once. `0` turns it off, and `--usage` sets it at the start.',
      d.SERVER_RESERVE,
    ),
    queue: num(
      'Requests that may wait while the server is at its limit. Without your own number it grows to as many as have their turn within `queueTime`. Past it: `503` with `Retry-After` (`retryAfter`), counted in the metrics.',
      d.SERVER_QUEUE,
    ),
    queueTime: whole(
      'Milliseconds that a request waits in `queue` at most. Then it gets the same `503`.',
      d.SERVER_QUEUE_TIME,
      1,
    ),
    reserveInterval: whole(
      'Milliseconds between two looks at the CPU and the memory, for `reserve`: shorter follows a peak sooner, and measures more often. Near the limit it looks four times as often.',
      d.CAPACITY_INTERVAL,
      1,
    ),
    aside: bool(
      'Bun, Node and Deno, with more than one worker: a route that calculates for long is answered by processes beside the workers, so that the other requests of its worker do not wait. They start when a route needs them and end after five minutes without one. It goes by the looks of `reserve`, so `reserve: 0` turns it off too. The code beside a server in Duoryn that stays JavaScript gets them too; a Rust server needs none.',
      d.SERVER_ASIDE,
    ),
    retryAfter: whole(
      '`Retry-After` seconds of the `503` a full `queue` answers.',
      d.CAPACITY_RETRY_AFTER,
      0,
    ),
    restartDelay: whole(
      'Milliseconds before a TypeScript worker process (a thread on Deno) that died is started again: it keeps one that dies at once from restarting in a tight loop. Rust workers are threads of one process. On both runtimes also the pause before an `init` that failed is tried again; each further pause is twice as long, up to 30 seconds.',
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
        dotfiles: bool('Serve dotfiles. `/.well-known/` is served without it.', d.STATIC_DOTFILES),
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
            cacheEntries: num(
              'Compressed copies of files kept in memory (`0`: none).',
              d.COMPRESS_CACHE_ENTRIES,
            ),
          },
        },
      ],
    },
    limits: {
      type: 'object',
      doc: 'Request limits.',
      keys: {
        bodyBytes: num('Largest request body (413 above).', d.BODY_LIMIT),
        headersTimeout: num(
          'Milliseconds to receive the headers. On Bun, and on the Rust server after the first request of a connection, `keepAliveTimeout` holds for them; Deno has limits of its own. `0`: no limit.',
          d.HEADERS_TIMEOUT,
        ),
        requestTimeout: num(
          'Milliseconds to receive the whole request. On Bun, and over HTTP/2 on Node, the longest pause in its body: Bun takes seconds up to 255, and less than 16 KB a second is a pause to it. Also the longest time a client may take nothing of an answer. On Bun, from 1.5 on, that is for static files only, and up to three times as long. Deno has limits of its own. `0`: no limit.',
          d.REQUEST_TIMEOUT,
        ),
        keepAliveTimeout: num(
          'Seconds a connection stays open without a request. With `connections` on Node and the Rust server the default is 75. Bun takes 5 to 255 and looks every 4 seconds; Deno has limits of its own. `0`: no limit.',
          d.KEEP_ALIVE_TIMEOUT,
        ),
        unreadBytes: whole(
          'Bytes that one HTTP/2 or HTTP/3 connection may have sent before the app has read them, on Node and the Rust server. An upload sends no more than this in the time of a way there and back, so a larger number makes large uploads from far away faster and may take more memory. 65,535 at least. Bun and Deno have limits of their own.',
          d.LIMIT_UNREAD_BYTES,
          65_535,
        ),
        requests: whole(
          'Requests that run at once in a TypeScript worker, or in the Rust server; more wait in `server.queue`. `0`: no limit.',
          d.LIMIT_REQUESTS,
          0,
        ),
        connections: whole(
          'Connections that are open at once in a worker on Node, or in the Rust server. One more closes the longest idle one, and gets a 503 when none is idle. Not on Bun and Deno. `0`: no limit.',
          d.LIMIT_CONNECTIONS,
          0,
        ),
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
          'Calls to one origin waiting for an answer at a time; further calls wait their turn, inside their timeout. A turn ends when the answer arrives, before its body is read. `0`: no limit. Not on Cloudflare, which sets its own.',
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
    forwardedHeaders: {
      type: 'enum',
      values: ['x-forwarded', 'forwarded'],
      default: d.FORWARDED_HEADERS,
      doc: 'Use only the header family written by your trusted proxy. Requires trustProxy.',
    },
    forwardedHost: bool(
      "Take the site's host from `X-Forwarded-Host`, not from `Host`. For a proxy that changes `Host` and writes this header itself: a visitor can send it through any other. Requires trustProxy.",
      d.FORWARDED_HOST,
    ),
    trustProxy: {
      type: 'union',
      of: [{ type: 'boolean' }, { type: 'number' }],
      doc: 'Trust the `X-Forwarded-*` (or `Forwarded`) headers: the number of [proxies in front](/docs/deployment#forwarded-request-headers). `true` takes the first address in the header, which a visitor can write unless your proxy replaces it.',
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
              'Readiness path: 503 until `init` in `src/hooks.ts` has finished, while its `ready` fails, while the queue of the jobs does not answer, and while draining.',
              d.READY_PATH,
            ),
            timeout: whole(
              'Milliseconds that `ready` in `src/hooks.ts` may take. After that the readiness check answers 503.',
              d.HEALTH_TIMEOUT,
              1,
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
              `\`service.name\` on everything sent. \`${d.OTEL_SERVICE_NAME_ENV}\` overrides it, and so does a \`service.name\` in \`${d.OTEL_RESOURCE_ATTRIBUTES_ENV}\`.`,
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
            stopTimeout: whole(
              'Milliseconds a stop waits at most for the last send, after `onStop` and within `shutdown.timeout`. `0` sends nothing then.',
              d.OTLP_STOP_TIMEOUT,
              0,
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
          doc: 'Signals that stop the server. `false`: your own program handles them, and the [errors that nobody caught](/docs/error-handling#reporting-errors).',
          default: d.SHUTDOWN_SIGNALS,
        },
        timeout: num(
          'Milliseconds a stop takes at most. Requests and jobs have all but the last second of it to finish.',
          d.SHUTDOWN_TIMEOUT,
        ),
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
