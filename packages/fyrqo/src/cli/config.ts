import { existsSync, readFileSync } from 'node:fs'
import { availableParallelism, homedir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { siteOrigin } from '#adapters/utils/origin'
import type { ApiDocsOptions } from '#api-docs'
import type { RustDriver } from '#compiler/rust'
import { assertValid, type Env, readEnv, resolveEnv, type Stage } from '#config'
import * as d from '#config/all-defaults'
import { hasMethods, isRecord } from '#config/guards'
import type { HeaderRule, HeadersConfig, SecurityConfig } from '#config/headers'
import { isCookieName } from '#config/http'
import { type PathPattern, patternOf, type RouteLists } from '#config/paths'
import type { DataOptions } from '#data'
import type { TranslationProvider, TranslationStore } from '#i18n'
import type { JsonSchemaConverter, OpenApiOptions, SecurityScheme, WebhookSpec } from '#openapi'
import type { BuiltinRules, ConfigRules, PluginRules, Rules } from '#router'
import { pathRules } from '#router/rules'
import { basePrefix } from '#router/scan'
import type { ServeOptions } from '#serve/types'
import type { AppOptions, CorsOptions, Plugin } from '#server'
import type {
  ApiOptions,
  CdnOptions,
  JobsOptions,
  PathRule,
  SecurityCheck,
  RouteLists as SpecRouteLists,
  VersionRule,
} from '#spec'
import type { DepEquivalent } from './add.ts'
import { resolveBindings } from './bindings.ts'
import { noteReferencePages, type OldKeyUse, withBuiltins } from './builtins.ts'
import { resolveClients } from './clients.ts'
import { withAddresses } from './config-paths.ts'
import { type CreateOptions, checkCreate } from './create-options.ts'
import { type Definitions, elementDefinitions } from './elements.ts'
import { type EnvConfig, type ResolvedEnv, resolveEnvConfig } from './env.ts'
import { expandForms, namedBy } from './forms.ts'
import { freshModule } from './fresh.ts'

export { fileTranslationStore } from './i18n/file-store.ts'

import type { BrowserFiles } from './browser-files.ts'
import { type IconConfig, type ResolvedIcon, resolveIcon } from './icons.ts'
import type { ImagesConfig, ResolvedImages } from './images/index.ts'
import { checkSystem } from './languages/hosts.ts'
import { SYSTEMS, type System } from './languages/systems.ts'
import { type DataConfig, resolveData } from './native-data.ts'
import type { OgOptions } from './og.ts'
import { withBuildLists } from './options.ts'
import { CONFIG_FILE, checkOutDir, otherConfigs } from './out-dir.ts'
import { forPageFiles } from './page-files.ts'
import { checkPlugins } from './plugins.ts'
import { type PublicAssets, type PublicAssetsConfig, publicAssets } from './public-assets.ts'
import { type PwaConfig, type ResolvedPwa, resolvePwa } from './pwa.ts'
import {
  type Deployment,
  type Resources,
  resolveResources,
  resourceArgs,
} from './resource-options.ts'
import { isNative, RUNTIMES } from './runtimes.ts'
import { configSpec } from './schema.ts'
import type { FormConfig } from './service-types.ts'
import {
  type Isolation,
  type ResolvedService,
  readServiceFile,
  resolveService,
  type ServiceConfig,
  serviceConfig,
  serviceNames,
} from './services.ts'
import type { TypeScriptOptions } from './sources.ts'

export type { System } from './languages/systems.ts'
export type { FormConfig, Isolation, ServiceConfig, ServiceOptions } from './service-types.ts'

export type Runtime = 'ts' | 'rust' | 'duoryn'
/** The runtimes that adapters deploy and plugins see: a trial builds without either. */
type DeployedRuntime = Exclude<Runtime, 'duoryn'>

/** What a deployment adapter receives after `fyrqo build`. */
export interface AdapterContext {
  root: string
  /** The folder the build is made in. It takes the place of the config's `outDir` (`dist`) when all has succeeded. */
  outDir: string
  /**
   * Where a file of `outDir` is after the build. For a path that is written down: in a config file of the host, in a
   * script. In what `log` is given and in errors it is done already.
   */
  finalPath?: (path: string) => string
  /** Static assets to serve as-is: `public/` plus the hashed bundles under `assetsPrefix` (`/_fyrqo/*`). */
  clientDir: string
  /** The app's sources (`srcDir`), for adapters that read files there (Cloudflare's `src/worker.ts`). */
  srcDir?: string
  /** Fyrqo's work folder (`workDir`, `.fyrqo` by default), absolute: generated files and caches go here. */
  workDir?: string
  /** ES module exporting `handler: (Request, platform?) => Promise<Response>` and `routes`. */
  serverEntry: string
  /** Fixed pages without actions or endpoints, before static output is removed from consideration. */
  pagePaths?: readonly string[]
  /** The query parameters that make a cached copy of their own (`revalidate.query`), by the path of a fixed page. */
  pageQueries?: Readonly<Record<string, readonly string[]>>
  /** URL paths prerendered to HTML files in `clientDir` (`/about` → `about.html`). */
  prerendered: string[]
  /** Response header rules (`security`, with the CSP hashes, and `headers`): for a `_headers` file or the like. */
  headers: Required<HeaderRule>[]
  /** Files cached for good: their URL prefix and `Cache-Control` (`server.static`; the prefix is `assetsPrefix` unless set). */
  immutable: { prefix: string; cacheControl: string }
  /** URL prefix of the files the build wrote (`assetsPrefix`, `/_fyrqo/` by default): their folder in `clientDir`. */
  assetsPrefix?: string
  /** With `icon` in the config: writes Tauri's icons into a Tauri project; returns the files. */
  icons?: {
    tauri: (tauriDir: string) => Promise<string[]>
    /** The PNG icons of a browser extension, into `dir`; returns their file names by size. */
    extension?: (dir: string) => Promise<Record<string, string>>
  }
  /** Compiles files of the host's own for the browser, as the app's islands are (a browser extension's scripts). */
  browser?: BrowserFiles
  /** `images`: the runtime loader and what it may ask for (Vercel and Netlify configure their image CDN). */
  images?: AdapterImages
  /**
   * With `services`: the one this build is for (its name and its start file's folder), and whether the adapter is its
   * own or the project's. What an adapter calls the app on the host carries the name.
   */
  service?: { name: string; dir: string; ownAdapter: boolean }
  /** With `services`: takes a name or a folder of the host; stops the build when another service of the run has it. */
  claim?: (what: string, hint: string) => void
  /**
   * With `og` in the config: draws the link preview images of these prerendered pages (URL paths) in `dir` and adds
   * their tags. An adapter that prerenders pages itself calls it on its output.
   */
  previews?: (dir: string, paths: string[]) => Promise<void>
  /** The resolved backend: which runtime this build targets. */
  backend?: { runtime: DeployedRuntime }
  /**
   * `--runtime rust`: the native server binary (in `dist/server`), and a builder for the same
   * app as a Cloudflare Rust Worker (`_worker.js` + `index.wasm` in `out`).
   */
  rust?: {
    binary: string
    /** Bun runs a part of the app beside the binary (`beside.js` next to it). */
    beside?: boolean
    /** The generated Rust for the app (`app.rs`), for hosts that compile it in (Tauri). */
    appRs?: string
    /**
     * Builds the Cloudflare Rust Worker into `out/_worker.js/`; `options.user` is `src/worker.ts`
     * (bundled next to the Wasm), `options.channels` adds `FyrqoChannels`. Returns what it exports.
     */
    worker?: (
      out: string,
      options?: {
        user?: { file: string; module: string; classes: string[]; handlers: string[] }
        channels?: boolean
        /** The jobs' crons Fyrqo added, the app's other ones, and the jobs queue the Worker consumes (`src/jobs`). */
        jobs?: { crons: string[]; others?: string[]; queue?: string }
        /** Gzip bytes over which the build warns (the adapter's `maxGzip`). */
        maxGzip?: number
      },
    ) => Promise<{
      worker: string
      wasm: string
      bytes: number
      /** Durable Object classes the Worker exports. */
      classes: string[]
      /** `scheduled` / `queue`, when the Rust crate defines them. */
      handlers: string[]
    }>
  }
  log: (message: string) => void
}

/** What an adapter needs to know about `images`. */
export interface AdapterImages {
  /** `none`, `vercel`, `netlify` or a URL template. */
  loader: string
  /** Every width `<Image>` may ask a runtime loader for. */
  widths: number[]
  quality: number
  /** Remote URL patterns the loader may fetch (`https://cms.example.com/**`). */
  remote: string[]
}

export interface Adapter {
  name: string
  /** Bundler target for the server build. Default `node` (also runs on Bun and Deno). */
  serverTarget?: 'node' | 'bun' | 'browser'
  /** Runtimes this adapter can deploy. Default `['ts']`. */
  runtimes?: DeployedRuntime[]
  /** The system the host runs, when it is always the same one. */
  system?: System
  /** `assetsPrefix` where the config names none, for a host that has no folder of the default's name. */
  assetsPrefix?: string
  /**
   * The host opens a page by the name of its file (`/about.html`), with no server that knows `/about`: a browser
   * extension. Pages load as documents there, without the client router and the PWA.
   */
  pageFiles?: true
  build: (ctx: AdapterContext) => Promise<void>
  /**
   * Files of the host, relative to `srcDir`, that run only on the server (Cloudflare: the Worker's own module,
   * with its bindings and secrets). A browser bundle that imports one fails the build.
   */
  serverOnly?: readonly string[]
  /** `fyrqo sync` and `fyrqo dev`: write the host's declarations into `.fyrqo/types` (Cloudflare: `Platform` from the bindings). */
  types?: (ctx: AdapterToolContext) => Promise<void>
  /** `fyrqo dev`: what the host would pass as `platform` (Cloudflare: local bindings). Kept across rebuilds. */
  devPlatform?: (ctx: AdapterToolContext) => Promise<DevPlatform | undefined>
}

/** What `types` and `devPlatform` receive. */
export interface AdapterToolContext {
  root: string
  srcDir: string
  /** The app's `data` options (`ctx.kv`, `ctx.db`). */
  data?: DataOptions
  /** Fyrqo's work folder (`workDir`, `.fyrqo` by default), absolute: generated files and caches go here. */
  workDir?: string
  /** A folder of this dev session for generated files (dev only). */
  sessionDir?: string
  /** With `services`: the one this is for, and whether the adapter is its own or the project's. */
  service?: { name: string; ownAdapter: boolean }
  log: (message: string) => void
}

/** A running dev platform (see `Adapter.devPlatform`). */
export interface DevPlatform {
  /** Merged into every dev request's `platform`. */
  platform: Record<string, unknown>
  /** Files whose change replaces it (and runs `types` again). */
  files: string[]
  /** Stops it; awaited on exit and when it is replaced. */
  dispose: () => Promise<void>
  /** Dev-only endpoints, answered before static files and the app (`/_fyrqo/dev/scheduled`). */
  routes?: Record<string, (request: Request) => Promise<Response>>
}

export interface Budgets {
  /** Max brotli-compressed KB for all emitted client JS together, including lazy chunks. */
  clientJs?: number
  /** Max reachable client JS for each page, including dynamic imports, in Brotli KiB. */
  pageJs?: number
  /** Per route pattern. Phase budgets use real prerendered documents. */
  routes?: Record<
    string,
    Partial<Record<'pageJs' | 'initial' | 'deferred' | 'interaction' | 'dynamic' | 'css', number>>
  >
  /** Max brotli-compressed KB for the CSS one page loads (with `css.split`: the shared sheet plus the largest total for one route). */
  css?: number
}

/** How the stylesheets are written. The dev server gives a page the same ones, unminified. */
export interface CssOptions {
  /** Local font aliases with measured percentages. Refer to the aliases from your font stack. */
  fontFallbacks?:
    | false
    | Record<
        string,
        {
          local: string
          sizeAdjust?: number
          ascentOverride?: number
          descentOverride?: number
          lineGapOverride?: number
        }
      >
  /**
   * `false` (default): one stylesheet for the app, linked by every page. `true`: a shared stylesheet plus one per
   * route (RFC 0009). `'layout'` also reuses ordered layout styles across pages with different CSS (RFC 0033).
   */
  split?: boolean | 'layout'
  /**
   * With `split`: a CSS file used by more than this fraction of the routes goes into the shared sheet. `app.css` and
   * the CSS of the root layout and of the boundary pages always do. The default is `0.5` for `true` and
   * `1` for `'layout'`. Set `0` to share every file.
   */
  shared?: number
  /** With `split`: warn when two files that set the same property of a selector reach a page in another order. Default `true`. */
  warnConflicts?: boolean
  /**
   * A prerendered page that uses a class whose rules only other routes load, with `split` or in another service. `'warn'`
   * (default) names the class, its stylesheet, the component and the page, `'error'` also stops the build.
   */
  missing?: 'warn' | 'error' | false
  /** Ask Bun to target Chrome 80 and Safari 14. Support varies by CSS feature. Default `false` keeps modern syntax. */
  transpile?: boolean
  /** Drop comments and spare whitespace from production stylesheets. Default `true`. */
  minify?: boolean
}

/** The functions in an app's own `.duo` files (RFC 0046). */
export interface DuorynOptions {
  /**
   * The Duoryn compiler, its portable edition: a path from the root. A `.mjs` runs with Bun. Without it:
   * `FYRQO_DUORYN`, then `duoryn` on the PATH.
   */
  compiler?: string
  /**
   * Processes of a server in Duoryn (`runtime: 'duoryn'`) that compute at once, 1 to 65536. A request that waits, such as
   * for the JavaScript beside it, holds none of them, and others stand in for those that compute for long.
   * Without it: one for each processor of the machine that it runs on, at least 8.
   */
  workers?: number
  /**
   * Requests that may wait at once in a server in Duoryn for the JavaScript or the Rust server behind it, 1 to 772000.
   * Further ones get a 503 at once. One takes up to 135 KB of memory. Without it: as many as fit into a quarter of
   * the memory that the server may use, at least 256.
   */
  waiting?: number
  /**
   * The most processes that run the functions beside a server, where Duoryn is a program of its own. Each has one call
   * at a time. One starts with the first call, and more when all are busy. Default: the processors, less the tenth that
   * the server leaves free (`server.reserve`).
   */
  processes?: number
  /**
   * Milliseconds one call may take there. Then its process is ended and the call fails. `false`: no limit but the
   * day after which a program ends a call by itself. Default 30000. WebAssembly runs in the server's own thread, where nothing can stop a call.
   */
  timeLimit?: number | false
}

/** Building the Rust runtime. */
export interface RustOptions {
  /** Cargo target dir, shared by projects so crates compile once. Default `~/.cache/fyrqo/cargo-target`. */
  targetDir?: string
  /**
   * How large `targetDir` may get, in bytes. After a build that finds it larger, what no build has used for the longest
   * time is removed. Default 10 GiB for the shared folder; a `targetDir` of your own is left alone unless you set this.
   * `0` removes nothing.
   */
  cacheBytes?: number
  /** Parallel compile jobs. Default: half the CPU cores. */
  jobs?: number
  /** `cargo build --release`. Default `true`. */
  release?: boolean
  /** Server binary name in `dist/server`. Default `app`. */
  binary?: string
  /** Generated crate directory, relative to the root. Default `rust` in `workDir`. */
  genDir?: string
  /** A local checkout of the `fyrqo` crates (instead of crates.io). */
  fyrqo?: string
}

export interface BackendOptions {
  /** `ts` (default) or `rust`. Chosen at build time; `--runtime` / `FYRQO_RUNTIME` override it. */
  runtime?: Runtime
  /**
   * The system the server runs on, when it is not the one of the machine that builds: `linux-x64`, `linux-arm64`, the
   * same with `-musl` (Alpine), `macos-x64`, `macos-arm64`, `windows-x64` or `windows-arm64`. `--system` overrides it.
   * It decides how the functions in `.duo` files and the Rust code are built.
   */
  system?: System
  /**
   * Which routes this build serves: `include` first (none: every route), then `exclude`. A path is a base (`/api` is
   * `/api` and everything under it), `*` one segment, `{ path, exact: true }` that path alone. A route left out is not
   * built and answers 404; `--include` / `--exclude` or `FYRQO_ROUTES_INCLUDE` / `FYRQO_ROUTES_EXCLUDE` narrow it at
   * deploy time.
   */
  routes?: RouteLists
  /** Rust runtime: the app's server crate directory. Default `server`. */
  crate?: string
  /**
   * Rust runtime: what happens to code that can't be compiled, such as a call of an npm package. `beside` (default): it
   * stays JavaScript, which Bun runs beside the server, and the build lists each piece with its reason. `refuse`: the
   * build stops there, for an app that must not need Bun.
   */
  javascript?: 'beside' | 'refuse'
  /**
   * Rust runtime: how many processes of Bun beside the server run the code that stays JavaScript. `'auto'` (default):
   * one, and one more each time that those that run are busy with computing, up to the processors the server uses. Each
   * has the modules of the app, and what they keep, for itself: `1` when a module keeps something all visitors share.
   */
  processes?: number | 'auto'
  /** Cross-origin access for browsers on other origins. Off unless set. */
  cors?: CorsOptions | false
}

/**
 * The production server (`@fyrqo/serve` on Bun, Node and Deno; `fyrqo-server` in Rust). Plain
 * data, because it is written into the build. `--port`, `--host`, `--include` and `--exclude`, and the `PORT` /
 * `HOST` environment variables override it at deploy time.
 */
export type ServerOptions = Omit<
  ServeOptions,
  'static' | 'env' | 'logs' | 'requiredEnv' | 'perProcess'
> & {
  /** Static files. Prerendered pages follow `app.trailingSlash`, which the build writes here. */
  static?: Omit<NonNullable<ServeOptions['static']>, 'dir' | 'trailingSlash'>
  logs?:
    | boolean
    | { dev?: boolean; preview?: boolean; production?: boolean }
    | { format?: 'json' | 'text'; redact?: string[] }
}

export interface FyrqoConfig {
  /** Optional resource limits, scoped to the app. */
  resources?: Resources
  /** Named deployment profile. False disables inherited deployment. */
  deploy?: Deployment | false
  /** Deployment adapter. Default: `fyrqo/adapters/bun`. */
  adapter?: Adapter
  /**
   * Plugins (RFC 0031), around `src/hooks.ts`, the layouts and the routes: `derive` and `before` in this order,
   * `after` in reverse. None unless listed.
   */
  plugins?: readonly Plugin[]
  /** Which runtime serves the app, and what it serves. */
  backend?: BackendOptions
  /** The production server: compression, limits, proxies, request ids, health, logs, shutdown. */
  server?: ServerOptions
  /** Fyrqo apps are TypeScript: which tsconfig to check and how strict it must be. */
  typescript?: TypeScriptOptions
  /** Project setup choices used by init, add and generate. */
  create?: CreateOptions
  /** Repository generators run by sync and dev before writing the framework declarations. */
  types?: {
    /** Each command is an executable followed by its literal arguments. */
    generate?: readonly (readonly [string, ...string[]])[]
    /** Participate when `fyrqo sync --workspace` visits this project. */
    workspace?: boolean
    /** Input files watched by dev, relative to the project root. */
    inputs?: readonly string[]
  }
  /**
   * Check that server code translates to Rust. Enabled automatically for the Rust runtime.
   * On the TypeScript runtime, set \`true\` to check compatibility during dev and build.
   * Explicit \`false\` restricts the app to the TypeScript runtime.
   */
  portable?: boolean
  /** OpenAPI document and API reference page. Both off unless enabled. */
  api?: ApiConfig
  /**
   * Other services' APIs, by name, from their OpenAPI documents (RFC 0019 §4): `fyrqo sync` writes
   * `.fyrqo/types/clients/<name>.d.ts`, so `createClient<Clients['billing']>()` is typed. Default: none.
   */
  clients?: Record<string, ClientConfig>
  /**
   * Objects in `ctx.platform.env`, by name: each is the export of that name of a package or of a file of the app
   * (`{ DB: './src/db.ts' }`). `fyrqo sync` types them. Default: none.
   */
  bindings?: Record<string, string>
  /** `fyrqo add`: npm packages and their Rust equivalents (adds to or overrides the built-in map). */
  deps?: { map?: Record<string, DepEquivalent> }
  /** Building the Rust runtime (`--runtime rust`). */
  rust?: RustOptions
  /** Functions in `.duo` files, called with `import { total } from 'duo:lib/prices'` (experimental). */
  duoryn?: DuorynOptions
  /** `ctx.kv` and `ctx.db` drivers (`{ kv: { driver: 'sqlite', path: 'data.db' } }`). */
  data?: DataConfig
  /**
   * Background jobs and schedules (`src/jobs/<name>.ts`, RFC 0023): their folder (`dir`, in `srcDir`), the queue
   * driver (`memory`, `database` on `ctx.db`, `cloudflare-queues`) and its bounds.
   */
  jobs?: JobsOptions & { dir?: string }
  /** Realtime channels (`src/channels/*.ts`): heartbeat, message size limit, transports. */
  realtime?: {
    heartbeat?: number
    maxMessageBytes?: number
    /** Bytes one connection may have waiting, each way, before it is closed. Default 1 MiB. */
    maxQueuedBytes?: number
    transports?: ('websocket' | 'sse' | 'webtransport')[]
  }
  /** Document defaults: `lang`, speculation `prerender`, `viewTransitions`, extra `head`, before-paint scripts. */
  app?: Omit<
    AppOptions,
    'dev' | 'routes' | 'cors' | 'data' | 'headers' | 'jobs' | 'api' | 'rules' | 'cdn'
  > & {
    /**
     * Purging a CDN by tag, off unless set: `revalidateTag()` drops the copies of the host `host` names too, with
     * the credentials from the environment variables `env` names. For another CDN, export `cdn` from src/hooks.ts.
     */
    cdn?: CdnOptions
    /**
     * Modules that run in `<head>` before the first paint: paths in the app (`./src/before-paint.ts`) or package
     * specifiers. Each default-exports `beforePaint(fn)` from `fyrqo/before-paint`.
     */
    beforePaint?: string[]
    /** The most bytes a before-paint script may have once minified. Default 4096. */
    beforePaintMaxBytes?: number
  }
  /**
   * Response headers by path, on every host and both runtimes: `{ '/*': { 'X-Robots-Tag': 'noindex' } }`.
   * An exact path or a prefix ending in `*`; `null` removes a header. Applied in order, after `security`.
   */
  headers?: HeadersConfig
  /**
   * Route rules by path (RFC 0019 §7): `{ '/api/**': { rateLimit: { limit: 100, window: 60 }, cache: false } }`.
   * Applied in order; a layout's, a route's and a method's own `rules` go over them, and `null` turns a key off. A
   * plugin's own key works here too.
   */
  rules?: Record<string, ConfigRules>
  /**
   * The app icon, from one SVG (best) or a PNG of at least 512×512: the build makes the favicon, the Apple touch
   * icon, the manifest's icons and Tauri's icons from it, and adds their tags to every page.
   */
  icon?: string | IconConfig
  /** Link preview images for every prerendered page, and their `og:` / `twitter:` tags. `true` for the built-in card. */
  og?: boolean | OgOptions
  /** Installable and offline: a web app manifest and a service worker. `true` for the defaults. */
  pwa?: boolean | PwaConfig
  /** `fyrqo/image`: the widths, formats and quality images are encoded at, priority, loaders. */
  images?: ImagesConfig
  /** Security headers, including a Content Security Policy with the hashes of Fyrqo's inline scripts. */
  security?: SecurityConfig
  /** Typed routes: `.fyrqo/types/routes.d.ts`, route id checks and `search` params. */
  routes?: RoutesConfig
  /** Translation (RFC 0007): text extracted from the code, rendered in the request's locale. Off unless set. */
  i18n?: I18nConfig
  /** Where reader preferences (`preference()` from `fyrqo/store`) are kept. */
  preferences?: {
    cookie?: string
    maxAge?: number
    /** `localStorage` key the preferences are mirrored to, for static hosting. Default `fyrqo-prefs`. */
    storageKey?: string
    /**
     * Milliseconds a prerendered page stays hidden at most while the head script swaps it for the reader's
     * locale. Default 300.
     */
    guardTimeout?: number
  }
  /**
   * Environment variables (RFC 0015). A variable stays on the server unless its name starts with `publicPrefix`
   * (`FYRQO_PUBLIC_`): those are read as `import.meta.env.FYRQO_PUBLIC_X` anywhere, inlined at build time.
   */
  env?: EnvConfig
  /** Server-only modules (RFC 0015): the build fails, with the import chain, when island code reaches one. */
  serverOnly?: ServerOnlyConfig
  srcDir?: string
  /** Where the route files are, in `srcDir`. Default `routes`. */
  routesDir?: string
  /** Where the realtime channels are, in `srcDir`. Default `channels`. */
  channelsDir?: string
  /** The middleware module in `srcDir`, without its extension. Default `hooks` (`hooks.ts` or `hooks.js`). */
  hooksFile?: string
  outDir?: string
  publicDir?: string
  /** Select files under publicDir for this app, including its images.public sources. */
  publicAssets?: PublicAssetsConfig
  /**
   * URL prefix of the files the build writes: island code, CSS, fonts and images from CSS, encoded images (`img/`)
   * and catalog chunks (`i18n/`). Also their folder in the client output. Starts and ends with `/`. Default
   * `/_fyrqo/`. Hosts cache everything under it for good (`server.static.immutablePrefix` follows it).
   */
  assetsPrefix?: string
  /**
   * Fyrqo's work folder, relative to the root: generated types (`types/`), generated Rust, caches and the dev
   * server's files. Default `.fyrqo`. Your tsconfig's `include` and `.gitignore` name it too.
   */
  workDir?: string
  /** Inline CSS up to this many bytes in `<head>`. A CSP that requires style hashes keeps per-route CSS linked. */
  inlineCssLimit?: number
  /** Fonts and raster images under this many bytes stay inline in CSS. SVG data URLs always stay inline. */
  cssAssetInlineLimit?: number
  /** Latin font files preloaded from CSS. */
  fontPreloads?: number
  /** How `fyrqo build` writes the stylesheets: one for the app or one per route, as written or lowered, minified. */
  css?: CssOptions
  /** Custom elements by tag, imported from the project root on pages that use them. */
  elements?: Parameters<typeof elementDefinitions>[0]
  /** Size budgets enforced by `fyrqo build`. */
  budgets?: Budgets
  /**
   * Source maps of a production build. `'hidden'`: written to `dist/sourcemaps/`, never served or linked, for an
   * error reporter to read stacks with; `true`: next to the files, linked, so anyone can read the source. The dev
   * server always has them.
   */
  sourcemap?: boolean | 'hidden'
  /**
   * Write the app's SBOM (CycloneDX JSON) to `dist/sbom.cdx.json` on every production build: its npm packages,
   * those bundled into the browser build, and the crates of the Rust server binary. `fyrqo build --sbom` turns it
   * on for one build.
   */
  sbom?: boolean
  /**
   * `document` (default): normal page loads, made instant by prerendering, 0 KB of JS.
   * `client`: links and forms update the page in place (about 10 KB), with navigation state,
   * loading UI, prefetching and enhanced forms. Same as `app.navigation`.
   */
  navigation?: AppOptions['navigation']
  /** Dev server port; preview uses the next one. Taken ports fall through to the next free one. */
  port?: number
  /** How many ports dev/preview try when the port is taken. */
  portAttempts?: number
  /**
   * Named applications. Each inherits the root config and can set routes, CORS, plugins,
   * localization, adapter and other app options inline or in an optional `defineService()` file. `fyrqo build` writes `dist/<name>/` for each,
   * `fyrqo dev` runs them all, `fyrqo start <name>` runs one. Default: none (the app is one service).
   */
  services?: Record<string, ServiceConfig>
  /**
   * The forms this app is built in, by name: a site, a desktop app, an extension. Each has the options of this config
   * with its own over them, and is a named app: `fyrqo build` writes `dist/<form>/` for each. With `services`, write
   * `forms` in the app that has them. Default: none.
   */
  forms?: Record<string, FormConfig>
  /** Named app to select for dev, preview and build when no name is given. Use --all for the workspace. */
  defaultService?: string
  /**
   * Services: a service's runtime import of another service's code (its routes, hooks, channels, jobs, start file
   * or folder). Types and shared code are fine. `'warn'` (default), `'error'` fails the build, `'off'` never checks.
   */
  isolation?: Isolation
  /** `fyrqo dev`. */
  dev?: {
    /**
     * Host names that the dev server answers for, besides `localhost`, `*.localhost`, addresses, the `hosts` of a
     * service, the domains of `i18n` and its `site`: `['app.test']` behind a proxy, `['.example.com']` with subdomains.
     */
    hosts?: string[]
    /** With `services`: each service on a port of its own (its `port`, else the next free one), instead of `/<name>` on the dev port. */
    servicePorts?: boolean
    /**
     * The compiled targets that the app is checked for after each build, whatever it runs on: what would stay JavaScript
     * there is said in the terminal. Default: `['duoryn', 'rust']`. `[]` checks none.
     */
    targets?: ('duoryn' | 'rust')[]
  }
}

export interface ServerOnlyConfig {
  /**
   * Folders, relative to the project root, whose modules are server-only. Default `['src/server']`. A file named
   * `*.server.ts` and a module that imports `fyrqo/server-only` are server-only wherever they are.
   */
  dirs?: string[]
}

export interface RoutesConfig {
  /** Write `.fyrqo/types/routes.d.ts` (and `.fyrqo/rust/routes.rs` with a crate). Default `true`. */
  types?: boolean
  /** `PageProps<'/x'>` (or `LayoutProps`, `RequestContext`) in a route file naming another route. Default `'error'`. */
  checkIds?: 'error' | 'warn' | false
  /** A query string that fails the route's `search` schema: `'defaults'` (default) or `'400'`. */
  invalidSearch?: 'defaults' | '400'
}

/** `i18n` in `fyrqo.config.ts` (RFC 0007 §10). */
export interface I18nConfig {
  /** The language the code is written in. */
  source: string
  /** Every locale, the source included. */
  locales: string[]
  routing?: 'prefix' | 'prefix-except-source' | 'domain' | 'query' | 'none'
  /** `domain` routing: host → locale. */
  domains?: Record<string, string>
  queryParam?: string
  /**
   * Path prefixes links never localize, besides the folders that hold endpoints only (found by the build) and
   * Fyrqo's own `/_fyrqo`: `['/files']`.
   */
  unlocalized?: string[]
  detect?: ('url' | 'cookie' | 'header' | 'country')[]
  /** Per-tag display, direction, ICU, plural and search/social metadata. */
  metadata?: Record<
    string,
    {
      name?: string
      dir?: 'ltr' | 'rtl'
      script?: string
      formatLocale?: string
      pluralLocale?: string
      og?: string
      hreflang?: string
    }
  >
  /** Browser language tag to configured locale, after an exact match. */
  aliases?: Record<string, string>
  /** Trusted host country to configured locale. Applies only with country in detect. */
  countries?: Record<string, string>
  /** Unprefixed paths eligible for detection under prefix-except-source. Defaults to the root only. */
  neutralPaths?: string[]
  /** Save a successful country match in the locale cookie on a document visit. */
  persistCountry?: boolean
  /** Allow approximate matches across writing systems. */
  crossScript?: boolean
  /** First matching neutral path rule. Link and indexing rules do not change generation. */
  pages?: Record<string, { locales?: string[]; index?: boolean; alternates?: boolean }>
  /** Generate optional static-host worker source in the work directory. */
  edge?: boolean
  cookie?: { name?: string; maxAge?: number } | false
  /** Enable a loopback-only catalog editor on the development server. */
  editor?: boolean
  /** Preview an expanded pseudo-translation in this existing locale during development. */
  pseudo?: string
  /** Drafting is explicit. A production build never calls a provider. */
  ai?: {
    /** Draft missing messages after successful development builds. */
    dev?: boolean
    requestsPerMinute?: number
    requestsPerHour?: number
    requestsPerDay?: number
    tokensPerMinute?: number
    tokensPerDay?: number
    /** Only messages in these source globs can leave the project. */
    include: readonly string[]
    provider?:
      | TranslationProvider
      | { command: readonly [string, ...string[]] }
      | { endpoint: string; tokenEnv?: string }
      /** The coding agent you are signed in to, as a command on this machine. */
      | { agent: 'claude' | 'codex'; model?: string }
    store?: TranslationStore
    batch?: { maxMessages?: number; maxTokens?: number }
    timeoutMs?: number
    retries?: number
    costPerMillion?: number
    /**
     * Terms, matched as whole words. `false` keeps one as it is: a draft without it is refused. A text is its
     * translation: the provider gets it, and `fyrqo i18n review` names it where a draft has another word.
     */
    glossary?: Record<string, string | false>
    instructions?: string
  }
  /** Locales written by people, never machine-translated. */
  authored?: string[]
  /** The language each locale is translated from. */
  from?: Record<string, string>
  /** Glob → source language, for code written in another language. */
  sourceByPath?: Record<string, string>
  ship?: 'all' | 'approved'
  fallback?: Record<string, string>
  missing?: 'source' | 'fallback' | 'key' | 'error'
  fuzzy?: 'source' | 'show'
  /**
   * How alike an old and a new source text must be (0 to 1) for `fyrqo i18n extract` to keep the old translation,
   * marked `fuzzy`. Default 0.6. `1` never carries a translation over.
   */
  fuzzyMatch?: number
  dir?: string
  format?: 'po' | 'json'
  attributes?: string[]
  /** Custom Elements Manifests by package path or file: which attributes of a tag are text, and which are links. */
  manifests?: string[]
  /** Build-only extractor for tokens that must keep identical spelling and counts after translation. */
  protect?: (text: string) => readonly string[]
  /** Explicit text fields in JSON, Markdown or a custom document format. */
  content?: readonly {
    include: string
    fields: readonly string[]
    /** Neutral page patterns that use these fields, independent of shared module imports. */
    routes?: readonly string[]
    extract?: (
      source: string,
      file: string,
    ) => readonly {
      field: string
      /** Overrides the rule's pages for this field. */
      routes?: readonly string[]
      text: string
      line: number
      context?: string
      notes?: string[]
    }[]
  }[]
  scripts?: string[]
  /** Collect route segments and publish translated links with prefix or domain routing. */
  translatePaths?: boolean
  switch?: 'swap' | 'reload'
  /** Absolute origin for alternate, canonical and sitemap URLs, and in the `url` of prerendered pages. */
  site?: string
  /**
   * User agents never redirected by `Accept-Language`, as substrings (any case): crawlers index every locale from
   * its own URL. Replaces the built-in list of search and link-preview bots. A client that sends no
   * `Accept-Language` is never redirected either way.
   */
  crawlers?: string[]
  /** Status of the redirect from `/` (or an unprefixed page with `prefix` routing) to the detected locale. Default 302. */
  redirectStatus?: 301 | 302 | 303 | 307 | 308
}

/** `i18n` with every option resolved. */
export interface ResolvedI18n {
  source: string
  locales: string[]
  routing: NonNullable<I18nConfig['routing']>
  domains: Record<string, string>
  queryParam: string
  unlocalized: string[]
  detect: ('url' | 'cookie' | 'header' | 'country')[]
  metadata: NonNullable<I18nConfig['metadata']>
  aliases: Record<string, string>
  countries: Record<string, string>
  neutralPaths?: string[]
  persistCountry: boolean
  crossScript: boolean
  translatePaths: boolean
  pages: NonNullable<I18nConfig['pages']>
  edge: boolean
  cookie: { name: string; maxAge: number } | false
  editor?: boolean
  pseudo?: string
  ai?: NonNullable<I18nConfig['ai']>
  authored: string[]
  from: Record<string, string>
  sourceByPath: Record<string, string>
  ship: 'all' | 'approved'
  fallback: Record<string, string>
  missing: 'source' | 'fallback' | 'key' | 'error'
  fuzzy: 'source' | 'show'
  fuzzyMatch: number
  /** Absolute. */
  dir: string
  /** Several services keep their translations in `dir`: what one of them does not use belongs to another. */
  shared?: boolean
  format: 'po' | 'json'
  attributes: string[]
  manifests: string[]
  protect?: NonNullable<I18nConfig['protect']>
  content: NonNullable<I18nConfig['content']>
  scripts: string[]
  switch: 'swap' | 'reload'
  site?: string
  /** Lowercase. */
  crawlers: string[]
  redirectStatus: number
}

/**
 * A convention's place in `srcDir` (`routesDir`, `channelsDir`, `hooksFile`), absolute. Inside it, so everything
 * that reads the sources (the dev server's watcher, the checks, message extraction) still finds it.
 */
function inSrc(srcDir: string, option: string, value: string): string {
  const to = resolve(srcDir, value)
  const rel = relative(srcDir, to)
  if (isAbsolute(value) || rel === '' || rel.startsWith('..') || isAbsolute(rel))
    throw new Error(`[fyrqo] ${option} is a path inside srcDir, not "${value}".`)
  return to
}

/**
 * A default URL inside the default assets folder (`/_fyrqo/img/`), inside the app's instead (`/assets/img/`): the
 * folders of the build keep their names under whatever `assetsPrefix` is.
 */
export function underAssets(assetsPrefix: string, url: string): string {
  return `${assetsPrefix}${url.slice(d.ASSETS_PREFIX.length)}`
}

/**
 * `assetsPrefix`, checked: a URL path of plain folder names with a slash at both ends. The build writes its files
 * into the folder of the same name, so a name is letters, digits, `-`, `_`, `.` or `~`, and has no leading dot
 * (static hosts, and Fyrqo's own file server, don't serve dot-folders).
 */
export function resolveAssetsPrefix(value: string = d.ASSETS_PREFIX): string {
  if (!/^\/(?:[\w~-][\w.~-]*\/)+$/.test(value))
    throw new Error(
      `[fyrqo] assetsPrefix is a URL path that starts and ends with "/", like "${d.ASSETS_PREFIX}" or "/static/", not "${value}". Each folder in it is letters, digits, "-", "_", "." or "~", and does not start with a dot.`,
    )
  if (value.startsWith(d.CHANNEL_PREFIX))
    throw new Error(
      `[fyrqo] assetsPrefix "${value}" is where realtime channels are served (${d.CHANNEL_PREFIX}<name>). Use another folder.`,
    )
  return value
}

function checkLocaleOptions(i: I18nConfig) {
  const invalid = (m: string): never => {
    throw new Error(`[fyrqo] i18n: ${m}`)
  }
  const known = (code: string) => i.locales.includes(code) || invalid(`unknown locale ${code}`)
  if (new Set(i.locales.map((l) => l.toLowerCase())).size !== i.locales.length)
    invalid('locales are listed twice.')
  if (i.cookie && i.cookie.name !== undefined && !isCookieName(i.cookie.name))
    invalid('invalid cookie name')
  for (const [code, meta] of Object.entries(i.metadata ?? {})) {
    known(code)
    if (meta.script && !/^[a-z]{4}$/i.test(meta.script)) invalid('script must have four letters')
    if (meta.og && !/^[\w-]+$/.test(meta.og)) invalid('invalid og locale')
    for (const value of [meta.hreflang, meta.formatLocale, meta.pluralLocale])
      if (value) Intl.getCanonicalLocales(value)
  }
  for (const [tag, code] of Object.entries(i.aliases ?? {})) {
    Intl.getCanonicalLocales(tag)
    known(code)
  }
  for (const [country, code] of Object.entries(i.countries ?? {})) {
    if (!/^[a-z]{2}$/i.test(country)) invalid('country keys need two letters')
    known(code)
  }
  for (const path of i.neutralPaths ?? [])
    if (!path.startsWith('/') || path.includes('//') || /[?#\\]/.test(path))
      invalid('neutralPaths needs root-relative paths without a query or fragment')
  if (i.persistCountry && i.cookie) {
    const { maxAge } = i.cookie
    if (maxAge !== undefined && (!Number.isSafeInteger(maxAge) || maxAge < 0))
      invalid('invalid locale cookie maxAge')
  }
  for (const [path, page] of Object.entries(i.pages ?? {})) {
    if (!path.startsWith('/') || path.includes('?') || path.includes('#'))
      invalid('pages match neutral paths beginning with /')
    if (page.locales) {
      if (!page.locales.length || page.locales.length !== new Set(page.locales).size)
        invalid(`${path} needs a non-empty list of distinct locales`)
      if (!page.locales.includes(i.source) && i.routing !== 'prefix' && i.routing !== 'domain')
        invalid(`${path} needs the source locale for the unprefixed page`)
      for (const code of page.locales) known(code)
    }
  }
  for (const start of Object.keys(i.fallback ?? {})) {
    const seen = new Set<string>()
    for (let next: string | undefined = start; next; next = i.fallback?.[next]) {
      if (seen.has(next)) invalid(`cyclic fallback for ${start}`)
      seen.add(next)
    }
  }
}

/** `i18n`: every option resolved and checked, defaults from `defaults.ts`. */
export function resolveI18n(root: string, i: I18nConfig): ResolvedI18n {
  const fail = (m: string): never => {
    throw new Error(`[fyrqo] i18n: ${m}`)
  }
  const tag = (code: string, what: string): string => {
    try {
      Intl.getCanonicalLocales(code)
    } catch {
      fail(`${what} "${code}" is not a BCP 47 language tag.`)
    }
    return code
  }
  if (!i.source || !i.locales?.length) throw new Error('[fyrqo] i18n requires source and locales')
  tag(i.source, 'source')
  for (const l of i.locales) tag(l, 'locale')
  if (!i.locales.includes(i.source)) fail(`locales must include the source ("${i.source}").`)
  if (new Set(i.locales).size !== i.locales.length) fail('locales are listed twice.')
  checkLocaleOptions(i)
  if (i.pseudo !== undefined && (!i.locales.includes(i.pseudo) || i.pseudo === i.source))
    fail('pseudo needs a configured target locale distinct from the source')
  if (i.ai?.dev && (!i.ai.provider || !i.ai.include?.length))
    fail('ai.dev needs a provider and a non-empty ai.include allowlist')
  const routing = i.routing ?? d.I18N_ROUTING
  if (i.translatePaths && (routing === 'query' || routing === 'none'))
    fail('translatePaths needs prefix, prefix-except-source or domain routing.')
  if (i.edge && !routing.startsWith('prefix'))
    fail('edge requires prefix or prefix-except-source routing.')
  if (i.neutralPaths && routing !== 'prefix-except-source')
    fail('neutralPaths requires prefix-except-source routing.')
  const domains = i.domains ?? {}
  if (routing === 'domain')
    for (const l of i.locales)
      if (!Object.values(domains).includes(l)) fail(`domain routing: no domain for "${l}".`)
  for (const [k, v] of [...Object.entries(i.from ?? {}), ...Object.entries(i.fallback ?? {})])
    if (!i.locales.includes(k) || !i.locales.includes(v))
      fail(`"${k}" → "${v}": both must be in locales.`)
  const redirectStatus = i.redirectStatus ?? d.I18N_REDIRECT_STATUS
  if (![301, 302, 303, 307, 308].includes(redirectStatus))
    fail(`redirectStatus must be 301, 302, 303, 307 or 308, not ${redirectStatus}.`)
  if (i.crawlers?.some((s) => typeof s !== 'string' || s === ''))
    fail('crawlers must be non-empty strings (parts of a user agent).')
  const cookie =
    i.cookie === false
      ? false
      : { name: i.cookie?.name ?? d.I18N_COOKIE, maxAge: i.cookie?.maxAge ?? d.I18N_COOKIE_MAX_AGE }
  return {
    source: i.source,
    locales: i.locales,
    routing,
    domains,
    queryParam: i.queryParam ?? d.I18N_QUERY_PARAM,
    unlocalized: i.unlocalized ?? [],
    detect: i.detect ?? (d.I18N_DETECT as ResolvedI18n['detect']),
    ...(i.neutralPaths ? { neutralPaths: i.neutralPaths } : {}),
    persistCountry: i.persistCountry ?? d.I18N_PERSIST_COUNTRY,
    metadata: i.metadata ?? {},
    aliases: Object.fromEntries(
      Object.entries(i.aliases ?? {}).map(([key, v]) => [key.toLowerCase(), v]),
    ),
    countries: Object.fromEntries(
      Object.entries(i.countries ?? {}).map(([key, v]) => [key.toUpperCase(), v]),
    ),
    crossScript: i.crossScript ?? d.I18N_CROSS_SCRIPT,
    translatePaths: i.translatePaths ?? d.I18N_TRANSLATE_PATHS,
    pages: i.pages ?? {},
    edge: i.edge ?? d.I18N_EDGE,
    cookie,
    ...(i.ai ? { ai: i.ai } : {}),
    ...(i.pseudo ? { pseudo: i.pseudo } : {}),
    ...(i.editor ? { editor: true } : {}),
    authored: i.authored ?? [],
    from: i.from ?? {},
    sourceByPath: i.sourceByPath ?? {},
    ship: i.ship ?? d.I18N_SHIP,
    fallback: i.fallback ?? {},
    missing: i.missing ?? d.I18N_MISSING,
    fuzzy: i.fuzzy ?? d.I18N_FUZZY,
    fuzzyMatch: i.fuzzyMatch ?? d.I18N_FUZZY_MATCH,
    dir: join(root, i.dir ?? d.I18N_DIR),
    format: i.format ?? d.I18N_FORMAT,
    attributes: i.attributes ?? [],
    manifests: i.manifests ?? [],
    ...(i.protect ? { protect: i.protect } : {}),
    content: i.content ?? [],
    scripts: i.scripts ?? [],
    switch: i.switch ?? d.I18N_SWITCH,
    ...(i.site ? { site: i.site.replace(/\/$/, '') } : {}),
    crawlers: (i.crawlers ?? d.I18N_CRAWLERS).map((s) => s.toLowerCase()),
    redirectStatus,
  }
}

export interface ResolvedConfig {
  resources?: Resources
  deploy?: Deployment | false
  root: string
  stage: Stage
  adapter: Adapter | undefined
  /** `plugins`, checked (each one's `validate` has run), without the built-ins (`fyrqo/plugins`). */
  plugins: readonly Plugin[]
  /** Config keys a built-in plugin replaces, still set (RFC 0031 §1): `fyrqo doctor` lists them. */
  oldKeys?: readonly OldKeyUse[]
  /** Options of the config that its host has no use for, and why: said by the build. */
  leftOut?: readonly string[]
  /** Optional default for a route that declares idempotency. */
  idempotency?: { ttl?: number }
  backend: {
    runtime: Runtime
    /** The system the server was asked to be built for. */
    system?: System
    routes: SpecRouteLists | undefined
    crate: string
    javascript: 'beside' | 'refuse'
    processes: number | 'auto'
    cors: CorsOptions | false
  }
  server: ServerOptions
  typescript: TypeScriptOptions
  create?: CreateOptions
  types?: NonNullable<FyrqoConfig['types']>
  portable: boolean
  deps: { map: Record<string, DepEquivalent> }
  api: ResolvedApi
  /** `clients`, each with its `cache` file (absolute). */
  clients: Record<string, Required<ClientConfig>>
  /** `bindings`: the module of each, a package or an absolute file. */
  bindings: Record<string, string>
  rustDrivers?: readonly RustDriver[]
  rust: Required<Omit<RustOptions, 'fyrqo'>> & { fyrqo?: string }
  duoryn?: DuorynOptions
  app: Omit<AppOptions, 'dev'>
  /** `app.beforePaint`: the modules, as written (paths resolve from the root), and the size limit. */
  beforePaint: { modules: string[]; maxBytes: number }
  headers: HeadersConfig
  /** `rules` as written: the header rules and the static hosts read them; `app.rules` has them resolved. */
  rules: Record<string, Rules>
  security: SecurityConfig
  icon?: ResolvedIcon
  pwa?: ResolvedPwa
  og?: OgOptions
  images: ResolvedImages
  i18n?: ResolvedI18n
  preferences: { cookie: string; maxAge: number; storageKey: string; guardTimeout: number }
  env: ResolvedEnv
  /** Folders whose modules are server-only (absolute). */
  serverOnly: { dirs: string[] }
  routes: Required<Omit<RoutesConfig, 'invalidSearch'>>
  srcDir: string
  /** The route files' folder (absolute). */
  routesDir: string
  /** The realtime channels' folder (absolute). */
  channelsDir: string
  /** The jobs' folder (absolute). */
  jobsDir: string
  /** The middleware module, without its extension (absolute). */
  hooksFile: string
  outDir: string
  publicDir: string
  /** Match a slash-separated path relative to publicDir. */
  publicAssets?: PublicAssets
  /** URL prefix of the build's files, with both slashes (`/_fyrqo/`). */
  assetsPrefix: string
  /** Fyrqo's work folder (absolute). */
  workDir: string
  inlineCssLimit: number
  cssAssetInlineLimit: number
  fontPreloads: number
  css: Required<CssOptions>
  elements?: Definitions
  budgets: Budgets & Required<Pick<Budgets, 'clientJs' | 'css'>>
  sourcemap: boolean | 'hidden'
  sbom: boolean
  port: number
  portAttempts: number
  /** `services` as written (each one's entry); `{}` without. */
  services: Record<string, ServiceConfig>
  defaultService?: string
  isolation: Isolation
  dev: {
    servicePorts: boolean
    hosts: readonly string[]
    targets: readonly ('duoryn' | 'rust')[]
  }
  /** Set when this config is one service's (`loadConfig(root, stage, overrides, name)`). */
  service?: ResolvedService
}

/** Overrides from the command line; they win over the environment and the config file. */
export interface ConfigOverrides {
  resources?: Resources
  runtime?: string | undefined
  /** `--system`. */
  system?: string | undefined
  /** `--allow-host`: names besides `dev.hosts`. */
  hosts?: string[] | undefined
  /** `fyrqo build --include / --exclude`: besides `backend.routes`. */
  routes?: RouteLists | undefined
}

/**
 * Identity helper that types `fyrqo.config.ts`; it keeps each plugin's own types, for `fyrqo sync`. `rules` takes the
 * built-in keys and those of the plugins listed here.
 */
export function defineConfig<
  const P extends readonly Plugin[] = readonly [],
  const S extends Record<string, ServiceConfig> = Record<string, ServiceConfig>,
  const F extends Record<string, FormConfig> = Record<string, FormConfig>,
>(
  config: Omit<FyrqoConfig, 'rules'> & {
    plugins?: P
    services?: S
    forms?: F
    rules?: Record<string, BuiltinRules & PluginRules<P[number]>>
  },
): FyrqoConfig & { plugins?: P; services?: S; forms?: F } {
  return config
}

function pick<T extends string>(
  what: string,
  value: string | undefined,
  allowed: readonly T[],
): T | undefined {
  if (value === undefined || value === '') return undefined
  if ((allowed as readonly string[]).includes(value)) return value as T
  throw new Error(`[fyrqo] Invalid ${what} "${value}": expected ${allowed.join(' or ')}.`)
}

/** Runtime: CLI flag, then environment variable, then config, then default. */
export function resolveBackend(
  backend: BackendOptions | undefined,
  overrides: ConfigOverrides = {},
): { runtime: Runtime; system?: System } {
  const runtime =
    pick<Runtime>('--runtime', overrides.runtime, RUNTIMES) ??
    pick<Runtime>(d.ENV_RUNTIME, readEnv(d.ENV_RUNTIME), RUNTIMES) ??
    backend?.runtime ??
    d.RUNTIME
  const system = pick<System>('--system', overrides.system, SYSTEMS) ?? backend?.system
  return { runtime, ...(system ? { system } : {}) }
}

/** What only a Rust server has. */
const rustBackend = (backend: BackendOptions | undefined) => ({
  crate: backend?.crate ?? d.RUST_CRATE,
  javascript: backend?.javascript ?? d.BACKEND_JAVASCRIPT,
  processes: backend?.processes ?? d.BACKEND_PROCESSES,
})

/** Fails when the adapter has not this runtime, or a system of its own. */
function checkTarget(
  adapter: Adapter | undefined,
  target: ReturnType<typeof resolveBackend>,
): void {
  checkAdapter(adapter, target.runtime)
  checkSystem(adapter, target)
}

/** `backend.routes` as the runtimes read it: each path an object, `exact` spelled out. */
export function routeLists(lists: RouteLists | undefined): SpecRouteLists | undefined {
  if (!lists) return undefined
  const rules = (ps: readonly PathPattern[]): PathRule[] => ps.map(patternOf)
  return {
    ...(lists.include ? { include: rules(lists.include) } : {}),
    ...(lists.exclude ? { exclude: rules(lists.exclude) } : {}),
  }
}

/** What to do about an adapter that is not for the chosen runtime. */
const ADAPTERS_FOR: Record<Runtime, string> = {
  ts: 'Pick an adapter for the TS runtime.',
  rust: 'Use fyrqo/adapters/rust, fyrqo/adapters/cloudflare or fyrqo/adapters/static.',
  duoryn:
    'A server in Duoryn needs none: leave out `adapter`. On this host the TS runtime runs, and the functions in `.duo` files with it.',
}

/** Fails clearly when the adapter cannot deploy the chosen runtime. */
export function checkAdapter(adapter: Adapter | undefined, runtime: Runtime): void {
  const supported: readonly Runtime[] = adapter?.runtimes ?? ['ts']
  if (adapter && !supported.includes(runtime))
    throw new Error(
      `[fyrqo] ${adapter.name} cannot deploy the ${runtime} runtime (it supports: ${supported.join(', ')}). ` +
        ADAPTERS_FOR[runtime],
    )
}

export interface ApiConfig {
  /** Local OpenAPI files or installed contracts packages that the build must implement. */
  implements?: string[]
  openapi?: {
    /** Generate the OpenAPI 3.2 document. Default `false`. */
    enabled?: Env<boolean>
    /**
     * Serve it at `path` (else only written at build time). Default `true`. No guard and no `before` hook runs for it:
     * check `ctx.url.pathname` in `handle` if it needs auth.
     */
    serve?: Env<boolean>
    /** Default `/openapi.json`. */
    path?: string
    /** Also write it to this file (relative to the root) at build time. */
    output?: string
    /** Default: the package.json name and version. */
    info?: OpenApiOptions['info']
    servers?: OpenApiOptions['servers']
    /** `components.securitySchemes`; `api.security` is the same map, and wins on a name both have. */
    security?: OpenApiOptions['security']
    include?: string[]
    exclude?: string[]
  }
  /**
   * Turns a schema of another library into JSON Schema, for the document and the Rust runtime, when the library
   * doesn't implement Standard JSON Schema itself (Valibot: `(s) => toJsonSchema(s)` from `@valibot/to-json-schema`).
   */
  toJsonSchema?: JsonSchemaConverter
  /**
   * The webhooks the app sends, by event name (`'order.paid': { payload: Order }`): listed, with their payload schemas,
   * in the document's `webhooks`. Sign each delivery with `sign()` from `fyrqo/server`.
   */
  webhooks?: Record<string, WebhookSpec>
  /**
   * Security schemes by name (OpenAPI Security Scheme objects: `{ bearer: { type: 'http', scheme: 'bearer' } }`):
   * the document's `components.securitySchemes`, and what `route({ security: ['bearer'] })` names. With
   * `securityCheck: 'enforce'`, such a route answers 401 with `WWW-Authenticate` when the request has no credential
   * where the scheme says; verifying one is the app's, in a guard or a `before` hook.
   */
  security?: Record<string, SecurityScheme>
  /** The schemes of every endpoint whose `route()` names none (`['bearer']`); `security: []` opens one. Default: none. */
  defaultSecurity?: string[]
  /**
   * `'document'` (the default): the schemes only go into the document and the typed client, and checking the
   * credential is the app's. `'enforce'`: a request without the credential a route's `security` needs is also a 401.
   */
  securityCheck?: 'enforce' | 'document'
  /**
   * Versions picked by a request header as well as by path: `{ header: 'Api-Version' }` routes `/users` with
   * `Api-Version: 2` to `src/routes/v2/users` (`path`, below `api.base`: `'/v{version}'`), when it exists.
   */
  version?: {
    header: string
    /** Where a version's endpoints are, below `api.base`, `{version}` in its last segment. Default `/v{version}`. */
    path?: string
    /** The version of a request without the header. Default: none (routed as its path says). */
    default?: string
  }
  /**
   * Serves every endpoint under this prefix without moving its folder: `'/v1'` answers `src/routes/users/+server.ts`
   * at `/v1/users`. Pages stay where their folders put them. Default: none.
   */
  base?: string
  /**
   * Checks each endpoint's answer against the schema its `responses` declare for the status: a JSON body that doesn't
   * match becomes a 500 problem naming the operation and the fields. Also what a channel sends, against its contract: a
   * reply that differs fails its call, an event that differs is named in the log. Default: on in `fyrqo dev` and tests,
   * off in `preview` and production builds.
   */
  validateResponses?: Env<boolean>
  docs?: Omit<ApiDocsOptions, 'tryIt' | 'services' | 'client'> & {
    /**
     * The API reference page. Default `false`. No guard and no `before` hook runs for it: check `ctx.url.pathname` in
     * `handle` if it needs auth.
     */
    enabled?: Env<boolean>
    /** `clients` whose documents get a reference page too, at `<path>/<name>`, with a service switcher. */
    clients?: string[]
    /** Default `/docs/api`. */
    path?: string
    tryIt?: Env<boolean>
    /** Write the page as static HTML at build time. */
    staticExport?: { enabled: boolean; out?: string }
  }
}

/** One client of `clients`: where its OpenAPI document is. */
export interface ClientConfig {
  /**
   * A URL (`https://billing.internal/openapi.json`, fetched by `fyrqo sync` only), a file (`./billing.json`, JSON or
   * YAML, from the root) or a package (`@acme/billing-contract`: its `openapi.json`).
   */
  openapi: string
  /** Where `fyrqo sync` keeps the fetched copy of a URL's document, from the root. Default `clients/<name>.json`. */
  cache?: string
}

export interface ResolvedApi {
  implements?: { files: string[]; options: OpenApiOptions }
  /** The document's options when the document or the docs page is on. */
  document: OpenApiOptions | null
  /** Serve the document at this path. */
  openapiPath: string | null
  output: string | null
  docs: (ApiDocsOptions & { path: string; staticOut: string | null; clients: string[] }) | null
  /** `api.toJsonSchema`. */
  toJsonSchema: JsonSchemaConverter | null
  /** `api.base`, when set. */
  base: string | undefined
  /** `api.validateResponses` for this stage. */
  validateResponses: boolean
  /** What the runtimes enforce (`security`, `defaultSecurity`, `version`), when the app sets any. */
  enforced: ApiOptions | undefined
}

async function resolveApi(
  root: string,
  api: ApiConfig | undefined,
  stage: Stage,
): Promise<ResolvedApi> {
  const o = api?.openapi
  const dc = api?.docs
  const openapiOn = resolveEnv(o?.enabled, stage, d.OPENAPI_ENABLED)
  const docsOn = resolveEnv(dc?.enabled, stage, d.API_DOCS_ENABLED)
  const toJsonSchema = api?.toJsonSchema ?? null
  const base = api?.base
  const validateResponses = resolveEnv(
    api?.validateResponses,
    stage,
    stage === 'dev' ? d.API_VALIDATE_RESPONSES_DEV : d.API_VALIDATE_RESPONSES,
  )
  const security = { ...o?.security, ...api?.security }
  const enforced = enforcedApi(security, api, base)
  const required = api?.implements?.length
    ? {
        implements: {
          files: api.implements,
          options: {
            info: { title: '', version: '' },
            security,
            ...(api.defaultSecurity ? { defaultSecurity: api.defaultSecurity } : {}),
          },
        },
      }
    : {}
  if (!openapiOn && !docsOn)
    return {
      ...required,
      document: null,
      openapiPath: null,
      output: null,
      docs: null,
      toJsonSchema,
      base,
      validateResponses,
      enforced,
    }
  let info = o?.info
  if (!info) {
    const file = join(root, 'package.json')
    const pkg = existsSync(file)
      ? ((await Bun.file(file).json()) as { name?: string; version?: string })
      : {}
    info = { title: pkg.name ?? 'API', version: pkg.version ?? '0.0.0' }
  }
  const document: OpenApiOptions = {
    info,
    ...(o?.servers ? { servers: o.servers } : {}),
    ...(Object.keys(security).length > 0 ? { security } : {}),
    ...(api?.defaultSecurity ? { defaultSecurity: api.defaultSecurity } : {}),
    ...(o?.include ? { include: o.include } : {}),
    ...(o?.exclude ? { exclude: o.exclude } : {}),
    ...(api?.webhooks ? { webhooks: api.webhooks } : {}),
    ...(enforced?.version ? { version: documentedVersion(enforced.version) } : {}),
  }
  let docs: ResolvedApi['docs'] = null
  if (docsOn && dc) {
    const { enabled: _e, path, tryIt, staticExport, clients, ...rest } = dc
    docs = {
      ...rest,
      clients: clients ?? [],
      path: path ?? d.API_DOCS_PATH,
      tryIt: resolveEnv(tryIt, stage, d.API_DOCS_TRY_IT),
      staticOut: staticExport?.enabled ? (staticExport.out ?? d.API_DOCS_STATIC_OUT) : null,
    }
  }
  return {
    ...required,
    document,
    openapiPath:
      openapiOn && resolveEnv(o?.serve, stage, d.OPENAPI_SERVE)
        ? (o?.path ?? d.OPENAPI_PATH)
        : null,
    output: openapiOn && o?.output ? join(root, o.output) : null,
    docs,
    toJsonSchema,
    base,
    validateResponses,
    enforced,
  }
}

/** A scheme as the runtimes check it: only what says where the credential is. */
const securityCheck = (scheme: SecurityScheme): SecurityCheck => ({
  type: scheme.type,
  ...(scheme.scheme === undefined ? {} : { scheme: scheme.scheme }),
  ...(scheme.in === undefined ? {} : { in: scheme.in }),
  ...(scheme.name === undefined ? {} : { name: scheme.name }),
})

/**
 * `api.security`, `api.defaultSecurity` and `api.version` as both runtimes read them (`options.json`). A default
 * naming an undeclared scheme, or a version path without `{version}` in its last segment, is an error: either would
 * leave endpoints open, or unreachable, without saying so.
 */
function enforcedApi(
  security: Record<string, SecurityScheme>,
  api: ApiConfig | undefined,
  base: string | undefined,
): ApiOptions | undefined {
  const unknown = (api?.defaultSecurity ?? []).filter((n) => !Object.hasOwn(security, n))
  if (unknown.length > 0)
    throw new Error(
      `[fyrqo] api.defaultSecurity names schemes api.security does not declare: ${unknown.join(', ')}`,
    )
  const keyless = Object.entries(security)
    .filter(
      ([, s]) => s.type === 'apiKey' && !(s.in === 'query' ? s.name : isCookieName(s.name ?? '')),
    )
    .map(([n]) => n)
  if (keyless.length > 0)
    throw new Error(
      `[fyrqo] api.security: an apiKey scheme needs a \`name\` (a header or cookie name is a token): ${keyless.join(', ')}`,
    )
  const out: ApiOptions = {}
  if (Object.keys(security).length > 0)
    out.security = Object.fromEntries(
      Object.entries(security).map(([name, scheme]) => [name, securityCheck(scheme)]),
    )
  if (api?.defaultSecurity) out.defaultSecurity = api.defaultSecurity
  if (api?.securityCheck) out.securityCheck = api.securityCheck
  const v = api?.version
  if (v) {
    // Every request reads it: a name that is no header name would fail them all.
    if (!isCookieName(v.header))
      throw new Error(
        `[fyrqo] api.version.header must be a header name: ${JSON.stringify(v.header)}`,
      )
    const path = v.path ?? d.API_VERSION_PATH
    const at = path.lastIndexOf('/')
    const segment = path.slice(at + 1)
    if (
      !path.startsWith('/') ||
      path.split('{version}').length !== 2 ||
      !segment.includes('{version}')
    )
      throw new Error(
        `[fyrqo] api.version.path must start with / and have {version} once, in its last segment: ${JSON.stringify(path)}`,
      )
    out.version = {
      header: v.header,
      prefix: basePrefix(base) + path.slice(0, at).replace(/\/+$/, ''),
      segment,
      ...(v.default === undefined ? {} : { default: v.default }),
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/** `api.version` as the document says it (`x-fyrqo-version`): its full path, with `api.base`. */
const documentedVersion = (v: VersionRule): NonNullable<OpenApiOptions['version']> => ({
  header: v.header,
  path: `${v.prefix}/${v.segment}`,
  ...(v.default === undefined ? {} : { default: v.default }),
})

/** `rust` with its defaults; `genDir` is relative to the project root. */
function resolveRust(
  root: string,
  workDir: string,
  rust: RustOptions | undefined,
): ResolvedConfig['rust'] {
  return {
    targetDir: expandHome(rust?.targetDir ?? d.RUST_TARGET_DIR),
    cacheBytes: rust?.cacheBytes ?? (rust?.targetDir ? 0 : d.RUST_CACHE_BYTES),
    jobs: rust?.jobs ?? Math.max(1, Math.floor(availableParallelism() / 2)),
    release: rust?.release ?? d.RUST_RELEASE,
    binary: rust?.binary ?? d.RUST_BINARY,
    genDir: rust?.genDir ? join(root, rust.genDir) : join(workDir, 'rust'),
    ...(rust?.fyrqo ? { fyrqo: rust.fyrqo } : {}),
  }
}

/** SQLite paths are relative to the project root (`:memory:` stays). */
/** `jobs` as the app options carry it: all but its folder, which is the build's. */
function jobOptions(jobs: JobsOptions & { dir?: string }): JobsOptions {
  const { dir: _dir, ...options } = jobs
  return options
}

/** `images`: every option resolved, defaults from `defaults.ts`. */
export function resolveImages(
  root: string,
  i: ImagesConfig = {},
  workDir: string = join(root, d.WORK_DIR),
  assetsPrefix: string = d.ASSETS_PREFIX,
): ResolvedImages {
  return {
    widths: i.widths ?? d.IMAGE_WIDTHS,
    densities: i.densities ?? d.IMAGE_DENSITIES,
    formats: i.formats ?? (d.IMAGE_FORMATS as ('avif' | 'webp')[]),
    quality: {
      avif: i.quality?.avif ?? d.IMAGE_QUALITY_AVIF,
      webp: i.quality?.webp ?? d.IMAGE_QUALITY_WEBP,
      jpeg: i.quality?.jpeg ?? d.IMAGE_QUALITY_JPEG,
      loader: i.quality?.loader ?? d.IMAGE_QUALITY_LOADER,
    },
    avifSpeed: i.avifSpeed ?? d.IMAGE_AVIF_SPEED,
    sizes: i.sizes ?? d.IMAGE_DEFAULT_SIZES,
    sizesAuto: i.sizesAuto ?? d.IMAGE_SIZES_AUTO,
    priority: i.priority ?? d.IMAGE_AUTO_PRIORITY,
    priorityMinWidth: i.priorityMinWidth ?? d.IMAGE_PRIORITY_MIN_WIDTH,
    loader: i.loader ?? d.IMAGE_LOADER,
    remote: i.remote ?? [],
    public: i.public ?? [],
    jobs: i.jobs ?? Math.max(1, Math.floor(availableParallelism() / 2)),
    jobsFit: i.jobs === undefined,
    maxPixels: i.maxPixels ?? d.IMAGE_MAX_PIXELS,
    maxAgeDays: i.cache?.maxAgeDays ?? d.IMAGE_CACHE_MAX_AGE_DAYS,
    cacheDir: join(workDir, 'cache', 'images'),
    prefix: underAssets(assetsPrefix, d.IMAGE_PREFIX),
    root,
  }
}

const expandHome = (p: string): string =>
  p === '~' || p.startsWith('~/') ? join(homedir(), p.slice(1)) : p

/** `name` from the app's package.json, if any. */
async function packageName(root: string): Promise<{ name?: string }> {
  const pkg = (await Bun.file(join(root, 'package.json'))
    .json()
    .catch(() => ({}))) as { name?: unknown }
  return typeof pkg.name === 'string' ? { name: pkg.name } : {}
}

/**
 * `app.isr` is gone: its keys moved to `app.revalidate` and `app.cache`. And `app.cache` is the options object now,
 * so a `CacheStore` given as `app.cache` itself is refused with where it goes. No alias: one way to write each.
 */
function movedCacheOptions(app: unknown, file: string): void {
  if (typeof app !== 'object' || app === null) return
  if ('isr' in app)
    throw new Error(
      `[fyrqo] ${file}: \`app.isr\` is gone. \`isr.staleWhileRevalidate\` is \`app.revalidate: { stale }\` (\`isr.serveStale: false\` is \`stale: false\`); \`isr.store\`, \`isr.maxEntries\` and \`isr.maxHosts\` are \`app.cache: { store, maxEntries, maxHosts }\`.`,
    )
  const cache: unknown = 'cache' in app ? app.cache : undefined
  if (hasMethods(cache, 'get', 'set', 'delete'))
    throw new Error(
      `[fyrqo] ${file}: \`app.cache\` is \`{ store, maxEntries, maxHosts }\` now: pass your CacheStore as \`app.cache.store\`.`,
    )
}

/**
 * A `SessionStore` object as `app.session.store` is refused: the options reach the built server as JSON, where the
 * object would lose its methods, and sessions meant to be kept (and ended) on the server must not land in the cookie
 * instead. An error, not a warning: it is the security of every session.
 */
function sessionStoreObject(app: unknown, file: string): void {
  const session: unknown = isRecord(app) ? app.session : undefined
  const store: unknown = isRecord(session) ? session.store : undefined
  if (typeof store === 'object' && store !== null)
    throw new Error(
      `[fyrqo] ${file}: \`app.session.store\` takes 'cookie' or 'kv' here: a SessionStore object can't reach the built server (its options are JSON). Pass it where the handler is made: createApp(manifest, { ...options, session: { ...options.session, store } }, seed).`,
    )
}

/**
 * A driver object in `data` or `jobs.driver` is refused with where it goes: the options reach the built server as
 * JSON, where it would lose its methods. `drivers` in src/hooks.ts is bundled into every server instead.
 */
function driverObjects({ data, jobs }: FyrqoConfig, file: string): void {
  /** A function, a class instance, or an object with methods: not options. */
  const isDriverObject = (v: unknown): boolean =>
    typeof v === 'function' ||
    (typeof v === 'object' &&
      v !== null &&
      (![Object.prototype, null].includes(Object.getPrototypeOf(v)) ||
        Object.values(v).some((x) => typeof x === 'function')))
  const refuse = (option: string, drivers: string): never => {
    throw new Error(
      `[fyrqo] ${file}: \`${option}\` is a driver object. The options reach the built server as JSON, where it would lose its methods: export it from src/hooks.ts instead, \`export const drivers = { ${drivers} } satisfies Drivers\` (\`import type { Drivers } from 'fyrqo/server'\`).`,
    )
  }
  if (isDriverObject(jobs?.driver)) refuse('jobs.driver', 'queue: …')
  if (typeof data !== 'object' || data === null) return
  const slots: [string, unknown][] = []
  for (const key of ['kv', 'db', 'files']) slots.push([key, Reflect.get(data, key)])
  for (const group of ['kvs', 'dbs']) {
    const named: unknown = Reflect.get(data, group)
    if (typeof named === 'object' && named !== null)
      for (const [name, v] of Object.entries(named)) slots.push([`${group}.${name}`, v])
  }
  for (const [where, slot] of slots) {
    const driver: unknown =
      typeof slot === 'object' && slot !== null ? Reflect.get(slot, 'driver') : undefined
    const [group, name] = where.split('.')
    if (isDriverObject(slot) || isDriverObject(driver))
      refuse(`data.${where}`, name ? `${group}: { ${name}: … }` : `${group}: …`)
  }
}

/** The checks on the config that `assertValid`'s schema can't make. */
function appChecks(config: FyrqoConfig, file: string): void {
  movedCacheOptions(config.app, file)
  sessionStoreObject(config.app, file)
  driverObjects(config, file)
  cdnPurgeFunction(config.app, file)
}

/** `fyrqo.config.ts` in `root` as written, checked against the options; `{}` without one. */
async function readConfigFile(root: string, prepare: typeof freshModule): Promise<FyrqoConfig> {
  const file = join(root, CONFIG_FILE)
  if (!existsSync(file)) {
    const [other] = existsSync(root) ? otherConfigs(root) : []
    if (!other) return {}
    throw new Error(
      `[fyrqo] ${other} is not read, so none of its options count: rename it to ${CONFIG_FILE}.`,
    )
  }
  const mod = (await import(prepare(file))) as { default?: FyrqoConfig }
  // An empty file, or one of comments, is a config without options. Anything else would be left out unsaid.
  const comments = /\/\*[\s\S]*?\*\/|\/\/.*/g
  if (mod.default === undefined && readFileSync(file, 'utf8').replace(comments, '').trim())
    throw new Error(
      `[fyrqo] ${CONFIG_FILE} has no default export, so none of its options count: write \`export default defineConfig({ … })\`.`,
    )
  const config = mod.default ?? {}
  if (config.backend && 'mode' in config.backend)
    throw new Error(
      `[fyrqo] ${CONFIG_FILE}: \`backend.mode\` is gone. List what this build serves in \`backend.routes\` (\`include: ['/api']\`, \`exclude: [...]\`), or leave it out to serve every route.`,
    )
  appChecks(config, CONFIG_FILE)
  assertValid(config, configSpec, CONFIG_FILE)
  if (config.create) checkCreate(config.create)
  if (config.types) {
    const { generate, inputs, workspace } = config.types
    if (
      (!generate?.length &&
        (workspace === undefined || generate !== undefined || inputs !== undefined)) ||
      generate?.some((command) => !command[0]?.trim() || command.some((arg) => arg.includes('\0')))
    )
      throw new Error('[fyrqo] types.generate needs a non-empty command for each generator')
    if (inputs?.some((file) => !file.trim() || file.includes('\0')))
      throw new Error('[fyrqo] types.inputs needs file names')
  }
  return expandForms(config)
}

/** Reads `fyrqo.config.ts` in `root` and returns the config with every default filled in, for a stage. */
export async function loadConfig(
  root: string,
  stage: Stage = 'production',
  overrides: ConfigOverrides & { trace?: (source: string, settings: object) => void } = {},
  service?: string,
  prepare = freshModule,
): Promise<ResolvedConfig> {
  const written = await readConfigFile(root, prepare)
  const names = serviceNames(root, written.services)
  const preferred = written.defaultService
  if (preferred !== undefined && !namedBy(written.services ?? {}, preferred).length)
    throw new Error(
      `[fyrqo] defaultService must name one of: ${names.join(', ') || '(no services configured)'}.`,
    )
  // The workspace supplies defaults. Runtime overrides belong to the selected targets alone.
  if (service === undefined) overrides.trace?.('project', written)
  if (service === undefined)
    return resolveConfig(
      root,
      stage,
      Object.keys(written.services ?? {}).length ? {} : overrides,
      written,
      written,
    )
  const resolved = resolveService(root, written, service)
  try {
    const own = serviceConfig(
      root,
      written,
      resolved,
      resolved.entry ? await readServiceFile(resolved.entry, prepare) : {},
      overrides.trace,
    )
    appChecks(own, `services.${service}`)
    const config = await resolveConfig(root, stage, overrides, own, written, service)
    if (config.i18n && names.length > 1)
      config.i18n.shared =
        !!resolved.form || config.i18n.dir === resolve(root, written.i18n?.dir ?? d.I18N_DIR)
    return { ...config, service: resolved }
  } catch (cause) {
    throw new Error(
      `[fyrqo] Service ${service} (${resolved.entry ?? CONFIG_FILE}): ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    )
  }
}

function resolveApp(config: FyrqoConfig) {
  // Before-paint modules are the build's input; the runtimes get the scripts it makes (the manifest).
  const {
    beforePaint = [],
    beforePaintMaxBytes = d.BEFORE_PAINT_MAX_BYTES,
    site: named,
    ...appOptions
  } = config.app ?? {}
  const site = siteOrigin(named)
  const app = {
    ...appOptions,
    ...(site ? { site } : {}),
    ...(config.navigation ? { navigation: config.navigation } : {}),
  }
  return { app, beforePaint, beforePaintMaxBytes }
}

/** Catch unusable settings before the browser constructs its shared observer. */
function checkLoading(config: FyrqoConfig): void {
  const islands = config.app?.islands
  if (
    islands?.sharedPreloadBytes !== undefined &&
    !Number.isSafeInteger(islands.sharedPreloadBytes)
  )
    throw new Error('[fyrqo] app.islands.sharedPreloadBytes needs a safe whole number of bytes.')
  if (islands?.visibleMargin !== undefined) {
    const parts = islands.visibleMargin.trim().split(/\s+/)
    if (
      parts.length > 4 ||
      parts.some(
        (part) =>
          !/^[+-]?(?:\d*\.)?\d+(?:e[+-]?\d+)?(?:px|%)$/i.test(part) ||
          !Number.isFinite(Number.parseFloat(part)),
      )
    )
      throw new Error('[fyrqo] app.islands.visibleMargin needs one to four px or % values.')
  }
  for (const [name, value] of Object.entries({
    'app.islands.propsWarn': islands?.propsWarn,
    'app.islands.idleTimeout': islands?.idleTimeout,
    'app.islands.idleFallback': islands?.idleFallback,
    'css.shared': config.css?.shared,
    'budgets.pageJs': config.budgets?.pageJs,
    'budgets.clientJs': config.budgets?.clientJs,
    'budgets.css': config.budgets?.css,
  })) {
    if (value === undefined) continue
    if (!Number.isFinite(value) || value < 0)
      throw new Error(`[fyrqo] ${name} needs a finite, nonnegative number.`)
    if (name === 'css.shared' && value > 1)
      throw new Error('[fyrqo] css.shared must be between 0 and 1.')
  }
}

/** Validate the effective options too, including values supplied by built-in plugins. */
function resolvePlugins(input: FyrqoConfig, root: string) {
  const resolved = withBuiltins(input, checkPlugins(input), root)
  const { config } = resolved
  if (config !== input) {
    appChecks(config, CONFIG_FILE)
    assertValid(config, configSpec, CONFIG_FILE)
  }
  checkLoading(config)
  return { ...resolved, config: withAddresses(config) }
}

function serviceResources(
  config: FyrqoConfig,
  root: string,
  workDir: string,
  assetsPrefix: string,
  overrides: ConfigOverrides,
  service?: string,
) {
  const resources = {
    ...config.resources,
    ...resourceArgs([], process.env, service),
    ...overrides.resources,
  }
  const server = resolveResources(resources, config.server ?? {})
  const rust = resolveRust(root, workDir, config.rust)
  const images = resolveImages(root, config.images, workDir, assetsPrefix)
  if (resources.buildJobs) {
    rust.jobs = Math.min(config.rust?.jobs ?? resources.buildJobs, resources.buildJobs)
    images.jobs = Math.min(config.images?.jobs ?? resources.buildJobs, resources.buildJobs)
  }
  return {
    server,
    rust,
    images,
    ...(Object.keys(resources).length ? { resources } : {}),
    ...(config.deploy !== undefined ? { deploy: config.deploy } : {}),
  }
}

const resolveDev = (
  dev: FyrqoConfig['dev'],
  overrides: ConfigOverrides,
): ResolvedConfig['dev'] => ({
  servicePorts: dev?.servicePorts ?? d.DEV_SERVICE_PORTS,
  targets: dev?.targets ?? d.DEV_TARGETS,
  hosts: [...(dev?.hosts ?? []), ...(overrides.hosts ?? [])],
})

/** The `css` options with their defaults. */
function resolveCss(css: CssOptions = {}): Required<CssOptions> {
  return {
    fontFallbacks: css.fontFallbacks ?? d.CSS_FONT_FALLBACKS,
    split: css.split ?? d.CSS_SPLIT,
    shared: css.shared ?? (css.split === 'layout' ? d.CSS_LAYOUT_SHARED : d.CSS_SHARED),
    warnConflicts: css.warnConflicts ?? d.CSS_WARN_CONFLICTS,
    missing: css.missing ?? d.CSS_MISSING,
    transpile: css.transpile ?? d.CSS_TRANSPILE,
    minify: css.minify ?? d.CSS_MINIFY,
  }
}

/** `config` with every default filled in; `written` is the config file as written (its `services`). */
async function resolveConfig(
  root: string,
  stage: Stage,
  overrides: ConfigOverrides,
  input: FyrqoConfig,
  written: FyrqoConfig,
  service?: string,
): Promise<ResolvedConfig> {
  const { config, left, plugins, ...builtIn } = forPageFiles(resolvePlugins(input, root))
  const target = resolveBackend(config.backend, overrides)
  const { runtime } = target
  const routes = routeLists(withBuildLists(config.backend?.routes, overrides.routes))
  const workspace = Object.keys(input.services ?? {}).length > 0
  if (!workspace) checkTarget(config.adapter, target)
  if (!workspace && isNative(runtime) && config.portable === false)
    throw new Error(
      '[fyrqo] `portable: false` apps run on the TS runtime only. Set `portable: true` (and fix what the check reports) to build for Rust.',
    )
  const workDir = join(root, config.workDir ?? d.WORK_DIR)
  const srcDir = join(root, config.srcDir ?? d.SRC_DIR)
  const assetsPrefix = resolveAssetsPrefix(config.assetsPrefix ?? config.adapter?.assetsPrefix)
  const cors = config.backend?.cors ?? false
  const icon = resolveIcon(config.icon, root)
  const pwa = config.pwa
    ? resolvePwa(config.pwa, {
        ...(config.app?.lang ? { lang: config.app.lang } : {}),
        ...(config.app?.trailingSlash ? { trailingSlash: config.app.trailingSlash } : {}),
        ...(await packageName(root)),
      })
    : undefined
  const { app, beforePaint, beforePaintMaxBytes } = resolveApp(config)
  const address = app.site ? { site: app.site } : {}
  const api = await resolveApi(root, config.api, stage)
  noteReferencePages(api, config.api ?? {}, Object.keys(written.services ?? {}))
  const { data, rustDrivers } = resolveData(config.data)
  const resolved: ResolvedConfig = {
    root,
    stage,
    adapter: config.adapter,
    plugins,
    ...(builtIn.idempotency ? { idempotency: builtIn.idempotency } : {}),
    ...(builtIn.oldKeys.length > 0 ? { oldKeys: builtIn.oldKeys } : {}),
    ...left,
    backend: {
      ...target,
      routes,
      ...rustBackend(config.backend),
      cors,
    },
    ...serviceResources(config, root, workDir, assetsPrefix, overrides, service),
    typescript: config.typescript ?? {},
    ...(config.create ? { create: config.create } : {}),
    ...(written.types ? { types: written.types } : {}),
    portable: config.portable ?? (isNative(runtime) || d.PORTABLE),
    deps: { map: config.deps?.map ?? {} },
    api,
    clients: resolveClients(root, config.clients),
    bindings: resolveBindings(root, config.bindings),
    ...(config.elements ? { elements: elementDefinitions(config.elements) } : {}),
    ...(rustDrivers ? { rustDrivers } : {}),
    ...(config.duoryn ? { duoryn: config.duoryn } : {}),
    app: {
      ...app,
      ...(routes ? { routes } : {}),
      cors,
      ...(data ? { data } : {}),
      ...(config.realtime ? { realtime: config.realtime } : {}),
      ...(config.jobs ? { jobs: jobOptions(config.jobs) } : {}),
      ...(config.routes?.invalidSearch ? { invalidSearch: config.routes.invalidSearch } : {}),
      ...(api.enforced ? { api: api.enforced } : {}),
      ...ruleOptions(config, plugins),
    },
    beforePaint: { modules: beforePaint, maxBytes: beforePaintMaxBytes },
    headers: config.headers ?? {},
    rules: config.rules ?? {},
    security: config.security ?? {},
    ...(icon ? { icon } : {}),
    ...(pwa ? { pwa } : {}),
    ...(config.og ? { og: { ...address, ...(config.og === true ? {} : config.og) } } : {}),
    ...(config.i18n ? { i18n: resolveI18n(root, { ...address, ...config.i18n }) } : {}),
    preferences: resolvePreferences(config),
    env: resolveEnvConfig(config.env, service),
    serverOnly: {
      dirs: (config.serverOnly?.dirs ?? [join(config.srcDir ?? d.SRC_DIR, d.SERVER_ONLY_DIR)]).map(
        (dir) => resolve(root, dir),
      ),
    },
    routes: {
      types: config.routes?.types ?? d.ROUTE_TYPES,
      checkIds: config.routes?.checkIds ?? d.ROUTE_ID_CHECK,
    },
    srcDir,
    routesDir: inSrc(srcDir, 'routesDir', config.routesDir ?? d.ROUTES_DIR),
    channelsDir: inSrc(srcDir, 'channelsDir', config.channelsDir ?? d.CHANNELS_DIR),
    jobsDir: inSrc(srcDir, 'jobs.dir', config.jobs?.dir ?? d.JOBS_DIR),
    hooksFile: inSrc(srcDir, 'hooksFile', config.hooksFile ?? d.HOOKS_FILE),
    outDir: join(root, config.outDir ?? d.OUT_DIR),
    publicDir: join(root, config.publicDir ?? d.PUBLIC_DIR),
    ...(config.publicAssets ? { publicAssets: publicAssets(config.publicAssets) } : {}),
    assetsPrefix,
    workDir,
    inlineCssLimit: config.inlineCssLimit ?? d.INLINE_CSS_LIMIT,
    cssAssetInlineLimit: config.cssAssetInlineLimit ?? d.CSS_ASSET_INLINE_LIMIT,
    fontPreloads: config.fontPreloads ?? d.FONT_PRELOADS,
    css: resolveCss(config.css),
    budgets: resolveBudgets(config.budgets),
    sourcemap: config.sourcemap ?? d.SOURCEMAP,
    sbom: config.sbom ?? d.SBOM,
    port: config.port ?? d.DEV_PORT,
    portAttempts: config.portAttempts ?? d.PORT_ATTEMPTS,
    services: written.services ?? {},
    ...(written.defaultService ? { defaultService: written.defaultService } : {}),
    isolation: written.isolation ?? d.SERVICE_ISOLATION,
    dev: resolveDev(written.dev, overrides),
  }
  checkOutDir(resolved, resolved.outDir)
  return resolved
}

const resolveBudgets = (budgets: FyrqoConfig['budgets']): ResolvedConfig['budgets'] => ({
  ...budgets,
  clientJs: budgets?.clientJs ?? d.BUDGET_CLIENT_JS,
  css: budgets?.css ?? d.BUDGET_CSS,
})

/**
 * `rules`, resolved into the app's options: what both runtimes read. A plugin's key (RFC 0031) names a listed plugin;
 * its value goes as written (JSON), and the plugin's schema checks it on the server.
 */
function ruleOptions(config: FyrqoConfig, plugins: readonly Plugin[]): Pick<AppOptions, 'rules'> {
  const rules = pathRules(
    config.rules,
    plugins.map((p) => p.name),
  )
  return rules.length > 0 ? { rules } : {}
}

/**
 * A `purge` function in `app.cdn` is refused with where it goes: the options reach the built server as JSON, where it
 * would be lost. `cdn` in src/hooks.ts is bundled into the server instead.
 */
function cdnPurgeFunction(app: FyrqoConfig['app'], file: string): void {
  const cdn: unknown = app?.cdn
  if (typeof cdn === 'object' && cdn !== null && typeof Reflect.get(cdn, 'purge') === 'function')
    throw new Error(
      `[fyrqo] ${file}: \`app.cdn.purge\` is a function. The options reach the built server as JSON, where it would be lost: export it from src/hooks.ts instead, \`export const cdn = { purge, tagHeader } satisfies CdnPurge\` (\`import type { CdnPurge } from 'fyrqo/server'\`).`,
    )
}

function resolvePreferences(config: FyrqoConfig) {
  return {
    cookie: config.preferences?.cookie ?? d.PREFERENCES_COOKIE,
    maxAge: config.preferences?.maxAge ?? d.PREFERENCES_MAX_AGE,
    storageKey: config.preferences?.storageKey ?? d.PREFERENCES_STORAGE_KEY,
    guardTimeout: config.preferences?.guardTimeout ?? d.PREFERENCES_GUARD_TIMEOUT,
  }
}
