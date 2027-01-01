/**
 * The areas of the `fyrqo` package (`packages/fyrqo/src/<area>/`, RFC 0010) and the entries each one offers the
 * others. An area imports another only through `#<area>` or `#<area>/<entry>` (the package's `imports` map,
 * written from this list by `bun scripts/gen-imports.ts`), never through its files.
 *
 * Entries map a name to a file in the area: `#serve/bun` is `src/serve/hosts/bun.ts`. They are the entry points
 * the area had as its own package (`@fyrqo/serve/bun`), so old specifiers map one to one.
 */
export const AREAS = {
  'api-docs': {},
  cli: {},
  // `rust-exports`: the names the CLI and the compiler give the functions of a crate.
  compiler: {
    rust: 'rust/index.ts',
    'rust-exports': 'rust/exports.ts',
    duoryn: 'duoryn/build.ts',
    wasm: 'wasm/index.ts',
  },
  config: {
    // The path of a request, without a `URL` where that is not needed.
    address: 'address.ts',
    // An app's answer without a promise, from the handler to the server.
    'at-once': 'at-once.ts',
    bodies: 'bodies.ts',
    api: 'api.ts',
    defaults: 'defaults.ts',
    'defaults-addresses': 'defaults/addresses.ts',
    'defaults-assets': 'defaults/assets.ts',
    'defaults-beside': 'defaults/beside.ts',
    'defaults-duoryn': 'defaults/duoryn.ts',
    'defaults-hosts': 'defaults/hosts.ts',
    'defaults-i18n': 'defaults/i18n.ts',
    'defaults-jobs': 'defaults/jobs.ts',
    'defaults-logs': 'defaults/logs.ts',
    'defaults-media': 'defaults/media.ts',
    'defaults-navigation': 'defaults/navigation.ts',
    'defaults-schema': 'defaults/schema.ts',
    'defaults-services': 'defaults/services.ts',
    'defaults-sessions': 'defaults/sessions.ts',
    'defaults-translator': 'defaults/translator.ts',
    'all-defaults': 'all-defaults.ts',
    'deps-map.json': 'deps-map.json',
    download: 'download.ts',
    duration: 'duration.ts',
    fs: 'fs.ts',
    field: 'field.ts',
    entities: 'entities.ts',
    env: 'env.ts',
    guards: 'guards.ts',
    'language-rules': 'language-rules.ts',
    headers: 'headers.ts',
    http: 'http.ts',
    // Addresses as bytes and as text, for the servers and the rate limits.
    ip: 'ip.ts',
    log: 'log.ts',
    // Steps of a request that wait only when they must.
    maybe: 'maybe.ts',
    'read-late': 'read-late.ts',
    packages: 'packages.ts',
    paths: 'paths.ts',
    prefetched: 'prefetched.ts',
    raster: 'raster.ts',
    selection: 'selection.ts',
    serial: 'serial.ts',
    keys: 'keys.ts',
    'keys-server': 'keys-server.ts',
    left: 'left.ts',
    made: 'made.ts',
    // What the server and the jobs do once for several requests.
    'shared-run': 'shared-run.ts',
    'standard-schema': 'standard-schema.ts',
    // Patterns of raw text in HTML, for the servers alone: a browser's bundle takes in all of `text`.
    'raw-text': 'raw-text.ts',
    text: 'text.ts',
    // Timers of any length, for the server and the jobs.
    timer: 'timer.ts',
    timing: 'timing.ts',
  },
  core: {
    'jsx-runtime': 'jsx-runtime.ts',
    'jsx-dev-runtime': 'jsx-runtime.ts',
    // What the server asks an `ErrorBoundary` for, and what follows a spread that reads signals. The index is
    // public, and these are not.
    flow: 'flow.ts',
    'live-props': 'live-props.ts',
    reactive: 'reactive.ts',
  },
  // `fs-files`: the name of the folder that the build must not take for its own.
  data: { conformance: 'conformance.ts', 'fs-files': 'fs-files.ts' },
  dom: {
    loader: 'loader.ts',
    'loader-router': 'loader-router.ts',
    elements: 'elements.ts',
    router: 'router.ts',
    navigation: 'navigation.ts',
    leave: 'leave.ts',
    morph: 'morph.ts',
    trusted: 'trusted.ts',
  },
  fmt: {},
  i18n: {
    resolve: 'resolve.ts',
    message: 'message.ts',
    static: 'static.ts',
    swap: 'swap.ts',
    // Which file of a prerendered page its reader gets: a script the build writes into those pages, and the client
    // router's part.
    choose: 'choose.ts',
    'open-file': 'open-file.ts',
    files: 'files.ts',
  },
  image: {},
  jobs: {},
  openapi: {
    client: 'client.ts',
    portable: 'portable.ts',
    // The CLI's: `fyrqo sync` types clients from documents, `fyrqo api diff` compares two.
    'client-types': 'client-types.ts',
    diff: 'diff.ts',
    // The API reference page's: `$ref`s resolved as the document's other readers do.
    types: 'types.ts',
  },
  realtime: {
    client: 'client.ts',
    server: 'server.ts',
    cloudflare: 'cloudflare.ts',
    limits: 'limits.ts',
    // `ctx.channels`, which the build links only into an app with channels.
    senders: 'senders.ts',
  },
  // `docs` and `match`: the statuses and URL patterns the OpenAPI document and the reference page read, without the
  // scanner (which reads files) or the public `fyrqo/router` entry.
  router: {
    rules: 'rules.ts',
    scan: 'scan.ts',
    docs: 'docs.ts',
    match: 'match.ts',
    codecs: 'codecs.ts',
    // What an answer returned by app code counts as, in every area that calls the app.
    answers: 'answers.ts',
    // The hooks, run without a promise where none of them makes one.
    hooks: 'hooks.ts',
  },
  // `types`: the server's options, for the config and `fyrqo/server`, without the index whose `serve()` imports
  // every host (a Workers app would type-check Node's modules). `listen`: the addresses in them, for the same reason.
  serve: {
    bun: 'hosts/bun.ts',
    // What the bundle of a Bun server loads before the app.
    'bun-responses': 'hosts/bun-responses.ts',
    duoryn: 'hosts/duoryn.ts',
    'duoryn-files': 'duoryn-files.ts',
    node: 'hosts/node.ts',
    deno: 'hosts/deno.ts',
    listen: 'listen.ts',
    // What the build's `beside.js` runs in Bun, next to a Rust server.
    beside: 'beside.ts',
    // The program with the app's functions in another language, which a JavaScript server starts and calls.
    program: 'program.ts',
    // Its part for whole routes, which only an app that has some bundles.
    'beside-route': 'beside-route.ts',
    // How a proxy's headers are read, for a host whose function reads them itself (AWS Lambda).
    proxy: 'proxy.ts',
    types: 'types.ts',
  },
  server: {
    runtime: 'runtime.ts',
    // `cache`: which `Cache-Control` forbids a shared copy (Vercel's prerender function).
    cache: 'cache.ts',
    // What a route in JavaScript beside a Rust server is run with: the server's own parts.
    context: 'context.ts',
    cookies: 'cookies.ts',
    disconnect: 'disconnect.ts',
    // Whether browsers make pages ahead, for a server in another language.
    document: 'document.ts',
    'endpoint-answer': 'endpoint-answer.ts',
    // What a page says in a language of its head and its `<html>`.
    i18n: 'i18n.ts',
    // Which `<script>` a browser runs.
    inventory: 'inventory.ts',
    // Bodies that are kept, for the copies the build renders.
    'kept-body': 'kept-body.ts',
    rules: 'rules.ts',
    session: 'session.ts',
    'session-owner': 'session-owner.ts',
    // `fyrqo/plugins`: the built-in plugins, made by the config (RFC 0031 §1).
    'builtin-plugins': 'builtin-plugins.ts',
  },
  spec: {},
  store: { 'before-paint': 'before-paint.ts', sync: 'sync.ts' },
  'adapters/aws-lambda': {},
  'adapters/bun': {},
  'adapters/cloudflare': { config: 'config.ts', runtime: 'runtime.ts' },
  'adapters/deno': {},
  'adapters/netlify': {},
  'adapters/node': {},
  'adapters/rust': {},
  // An app that is put into the build of another, for `fyrqo build`.
  'adapters/static': { join: 'join.ts' },
  'adapters/utils': {
    names: 'names.ts',
    background: 'background.ts',
    bundle: 'bundle.ts',
    // The headers and the address that prerendered files get, for the CLI and every adapter.
    endpoints: 'endpoints.ts',
    // The text of `_headers`, for an app that is put into the build of another.
    'header-blocks': 'header-blocks.ts',
    host: 'host.ts',
    origin: 'origin.ts',
    // The Bun a command gives the compiled program it starts, for the app's JavaScript beside it.
    'own-bun': 'own-bun.ts',
    // The entry of a build that Bun starts: the Bun adapter's, and that of a server in Duoryn.
    bun: 'bun.ts',
    paths: 'paths.ts',
    report: 'report.ts',
    rules: 'rules.ts',
    sitemap: 'sitemap.ts',
  },
  'adapters/vercel': {},
  'targets/extension': { client: 'client.ts' },
  'targets/tauri': { client: 'client.ts', init: 'init.ts' },
} satisfies Record<string, Record<string, string>>

export type Area = keyof typeof AREAS

/** Areas no other area imports: the CLI (with the public entry files) has no `#cli`. */
export const UNIMPORTED: readonly Area[] = ['cli']

/** Every area, longest first (so `adapters/node` is matched before a shorter name). */
export const AREA_NAMES = (Object.keys(AREAS) as Area[]).sort((a, b) => b.length - a.length)

/** The `imports` map of `packages/fyrqo/package.json`: types from `dist/` when published, source otherwise. */
export function importsMap(): Record<string, string | { types: string; default: string }> {
  const map: Record<string, string | { types: string; default: string }> = {}
  const target = (area: string, file: string) =>
    file.endsWith('.ts')
      ? {
          types: `./dist/${area}/${file.replace(/\.ts$/, '.d.ts')}`,
          default: `./src/${area}/${file}`,
        }
      : `./src/${area}/${file}`
  for (const area of Object.keys(AREAS).sort() as Area[]) {
    if (UNIMPORTED.includes(area)) continue
    map[`#${area}`] = target(area, 'index.ts')
    const entries = AREAS[area] as Record<string, string>
    // Entries whose file is not `<name>.ts` need their own key; the pattern covers the rest.
    for (const [name, file] of Object.entries(entries).sort())
      if (file !== `${name}.ts`) map[`#${area}/${name}`] = target(area, file)
    map[`#${area}/*`] = target(area, '*.ts')
  }
  return map
}
