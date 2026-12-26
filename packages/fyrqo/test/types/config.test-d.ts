// Type tests of `fyrqo/config` (RFC 0020). Type-checked by `bun run typecheck`, never run.
import { expectTypeOf } from 'bun:test'
import {
  type Adapter,
  type AdapterContext,
  type AdapterImages,
  type AdapterToolContext,
  type ApiConfig,
  type BackendOptions,
  type Budgets,
  type ClientConfig,
  type ConfigOverrides,
  type CssOptions,
  checkAdapter,
  type DevPlatform,
  type DuorynOptions,
  defineConfig,
  type FyrqoConfig,
  type I18nConfig,
  loadConfig,
  type ResolvedApi,
  type ResolvedConfig,
  type ResolvedI18n,
  type RoutesConfig,
  type Runtime,
  type RustOptions,
  resolveAssetsPrefix,
  resolveBackend,
  resolveI18n,
  resolveImages,
  routeLists,
  type ServerOnlyConfig,
  type ServerOptions,
  type System,
  underAssets,
} from 'fyrqo/config'
import { s } from 'fyrqo/openapi'
import { definePlugin } from 'fyrqo/server'

// defineConfig: the config as written, checked; its plugins keep their own types (for `fyrqo sync`).
expectTypeOf(defineConfig({})).toExtend<FyrqoConfig>()
expectTypeOf(
  defineConfig({
    publicAssets: { exclude: ['**/*.psd'] },
    services: {
      site: { publicAssets: { include: ['og/**'] }, og: { mode: 'files', missing: 'warn' } },
      api: { inherit: { publicAssets: false }, publicAssets: { include: [] } },
    },
  }),
).toExtend<FyrqoConfig>()
// @ts-expect-error file mode is spelled files
defineConfig({ og: { mode: 'file' } })
// @ts-expect-error public filters take arrays of globs
defineConfig({ publicAssets: { exclude: '**/*.psd' } })
export const config = defineConfig({ backend: { runtime: 'rust' }, port: 3000 })
// @ts-expect-error the runtimes are ts and rust
defineConfig({ backend: { runtime: 'go' } })
// @ts-expect-error an unknown option is a typo
defineConfig({ prot: 3000 })
// Path rules: the built-in keys, and those of the plugins the config lists.
const tenant = definePlugin({ name: 'tenant', rules: s.object({ required: s.boolean() }) })
defineConfig({
  plugins: [tenant],
  rules: { '/api/*': { tenant: { required: true }, cache: false } },
})
defineConfig({ plugins: [tenant], rules: { '/api/*': { tenant: null } } })
// @ts-expect-error the plugin's rule has a boolean
defineConfig({ plugins: [tenant], rules: { '/api/*': { tenant: { required: 'yes' } } } })
// @ts-expect-error no listed plugin has this key
defineConfig({ rules: { '/api/*': { tenant: { required: true } } } })
// @ts-expect-error a built-in key keeps its type
defineConfig({ plugins: [tenant], rules: { '/api/*': { bodyLimit: 'big' } } })
expectTypeOf<FyrqoConfig['adapter']>().toEqualTypeOf<Adapter | undefined>()
expectTypeOf<FyrqoConfig['backend']>().toEqualTypeOf<BackendOptions | undefined>()
expectTypeOf<FyrqoConfig['server']>().toEqualTypeOf<ServerOptions | undefined>()
expectTypeOf<FyrqoConfig['rust']>().toEqualTypeOf<RustOptions | undefined>()
expectTypeOf<FyrqoConfig['duoryn']>().toEqualTypeOf<DuorynOptions | undefined>()
expectTypeOf<DuorynOptions['compiler']>().toEqualTypeOf<string | undefined>()
expectTypeOf<FyrqoConfig['api']>().toEqualTypeOf<ApiConfig | undefined>()
expectTypeOf<FyrqoConfig['i18n']>().toEqualTypeOf<I18nConfig | undefined>()
expectTypeOf<FyrqoConfig['routes']>().toEqualTypeOf<RoutesConfig | undefined>()
expectTypeOf<FyrqoConfig['serverOnly']>().toEqualTypeOf<ServerOnlyConfig | undefined>()
expectTypeOf<FyrqoConfig['budgets']>().toEqualTypeOf<Budgets | undefined>()
expectTypeOf<FyrqoConfig['css']>().toEqualTypeOf<CssOptions | undefined>()
expectTypeOf<CssOptions>().toEqualTypeOf<{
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
  split?: boolean | 'layout'
  shared?: number
  warnConflicts?: boolean
  missing?: 'warn' | 'error' | false
  transpile?: boolean
  minify?: boolean
}>()
// `css` (RFC 0009): one stylesheet or one per route, as written or lowered, minified; every key optional.
defineConfig({
  css: {
    split: true,
    shared: 0.5,
    warnConflicts: false,
    missing: 'error',
    transpile: true,
    minify: false,
  },
})
defineConfig({
  css: { split: 'layout' },
  app: { islands: { lifecycle: true, preload: true, sharedPreloadBytes: 8192 } },
})
// @ts-expect-error only boolean or the layout mode
defineConfig({ css: { split: 'routes' } })

// Runtime and the backend.
expectTypeOf<Runtime>().toEqualTypeOf<'ts' | 'rust' | 'duoryn'>()
expectTypeOf<BackendOptions['runtime']>().toEqualTypeOf<Runtime | undefined>()
expectTypeOf(resolveBackend).returns.toEqualTypeOf<{ runtime: Runtime; system?: System }>()
expectTypeOf<System>().toExtend<string>()
expectTypeOf<BackendOptions['system']>().toEqualTypeOf<System | undefined>()
expectTypeOf<ConfigOverrides['system']>().toEqualTypeOf<string | undefined>()
expectTypeOf(resolveBackend).parameter(1).toEqualTypeOf<ConfigOverrides | undefined>()
expectTypeOf<ConfigOverrides['runtime']>().toEqualTypeOf<string | undefined>()
defineConfig({
  resources: { usage: '95%', memory: '2GiB' },
  services: {
    api: { inherit: { plugins: false }, deploy: { isolation: 'sev-snp' } },
    web: { inherit: false, deploy: false },
  },
})
// @ts-expect-error no workspace registry inside a named app
defineConfig({ services: { api: { inherit: { services: false } } } })
expectTypeOf(routeLists(undefined)).toBeNullable()
expectTypeOf(routeLists).parameter(0).toEqualTypeOf<BackendOptions['routes']>()

// Adapters: a name and a build; what a build and the tools receive.
export const adapter: Adapter = { name: 'mine', build: async () => {} }
// @ts-expect-error an adapter builds
export const noBuild: Adapter = { name: 'mine' }
expectTypeOf<Adapter['build']>().toEqualTypeOf<(ctx: AdapterContext) => Promise<void>>()
expectTypeOf<Adapter['runtimes']>().toEqualTypeOf<Exclude<Runtime, 'duoryn'>[] | undefined>()
expectTypeOf<Adapter['serverTarget']>().toEqualTypeOf<'node' | 'bun' | 'browser' | undefined>()
expectTypeOf<AdapterContext>().toExtend<{
  root: string
  outDir: string
  clientDir: string
  serverEntry: string
  prerendered: string[]
  log: (message: string) => void
}>()
expectTypeOf<AdapterContext['images']>().toEqualTypeOf<AdapterImages | undefined>()
expectTypeOf<AdapterImages>().toEqualTypeOf<{
  loader: string
  widths: number[]
  quality: number
  remote: string[]
}>()
expectTypeOf<AdapterToolContext>().toExtend<{ root: string; srcDir: string }>()
expectTypeOf<Adapter['devPlatform']>().toEqualTypeOf<
  ((ctx: AdapterToolContext) => Promise<DevPlatform | undefined>) | undefined
>()
expectTypeOf<DevPlatform>().toExtend<{
  platform: Record<string, unknown>
  files: string[]
  dispose: () => Promise<void>
}>()
expectTypeOf(checkAdapter).toEqualTypeOf<(adapter: Adapter | undefined, runtime: Runtime) => void>()

// Smaller option groups.
expectTypeOf<Budgets>().toEqualTypeOf<{
  clientJs?: number
  css?: number
  pageJs?: number
  routes?: Record<
    string,
    Partial<Record<'pageJs' | 'initial' | 'deferred' | 'interaction' | 'dynamic' | 'css', number>>
  >
}>()
expectTypeOf<RustOptions['release']>().toEqualTypeOf<boolean | undefined>()
expectTypeOf<ServerOptions>().toHaveProperty('logs')
expectTypeOf<ServerOnlyConfig>().toEqualTypeOf<{ dirs?: string[] }>()
expectTypeOf<RoutesConfig['checkIds']>().toEqualTypeOf<'error' | 'warn' | false | undefined>()
expectTypeOf<ApiConfig['base']>().toEqualTypeOf<string | undefined>()
expectTypeOf<ResolvedApi['validateResponses']>().toEqualTypeOf<boolean>()
expectTypeOf<ResolvedApi['openapiPath']>().toEqualTypeOf<string | null>()
// api.docs: the reference page (RFC 0031 §7).
type Docs = NonNullable<ApiConfig['docs']>
expectTypeOf<Docs['groups']>().toEqualTypeOf<'folders' | 'tags' | 'paths' | undefined>()
expectTypeOf<Docs['codeSamples']>().toEqualTypeOf<('curl' | 'fetch' | 'client')[] | undefined>()
expectTypeOf<Docs['clients']>().toEqualTypeOf<string[] | undefined>()
expectTypeOf<NonNullable<Docs['theme']>['mode']>().toEqualTypeOf<
  'system' | 'light' | 'dark' | undefined
>()
expectTypeOf<NonNullable<ResolvedApi['docs']>['clients']>().toEqualTypeOf<string[]>()
export const docsConfig = defineConfig({
  api: { docs: { enabled: true, groups: 'tags', clients: ['billing'], theme: { mode: 'dark' } } },
})
// @ts-expect-error groups are by folder or by tag
defineConfig({ api: { docs: { groups: 'files' } } })

// clients: another service's OpenAPI document, by name (RFC 0019 §4).
expectTypeOf<FyrqoConfig['clients']>().toEqualTypeOf<Record<string, ClientConfig> | undefined>()
expectTypeOf<ClientConfig>().toEqualTypeOf<{ openapi: string; cache?: string }>()
export const clients = defineConfig({ clients: { billing: { openapi: './billing.yaml' } } })
// @ts-expect-error a client names its document
defineConfig({ clients: { billing: { cache: 'clients/billing.json' } } })
expectTypeOf<ResolvedConfig['clients']>().toEqualTypeOf<Record<string, Required<ClientConfig>>>()

// i18n: written with a source and locales; resolved with every default.
expectTypeOf<I18nConfig>().toExtend<{ source: string; locales: string[] }>()
// @ts-expect-error i18n needs its locales
export const noLocales: I18nConfig = { source: 'en' }
expectTypeOf(resolveI18n).toEqualTypeOf<(root: string, i: I18nConfig) => ResolvedI18n>()
expectTypeOf<ResolvedI18n['routing']>().toEqualTypeOf<
  'prefix' | 'prefix-except-source' | 'domain' | 'query' | 'none'
>()
expectTypeOf<ResolvedI18n['cookie']>().toEqualTypeOf<{ name: string; maxAge: number } | false>()

// loadConfig: every default filled in.
expectTypeOf(loadConfig('.')).toEqualTypeOf<Promise<ResolvedConfig>>()
expectTypeOf<ResolvedConfig['backend']['runtime']>().toEqualTypeOf<Runtime>()
expectTypeOf<ResolvedConfig['port']>().toEqualTypeOf<number>()
expectTypeOf<ResolvedConfig['budgets']>().toEqualTypeOf<
  Budgets & Required<Pick<Budgets, 'clientJs' | 'css'>>
>()
expectTypeOf<ResolvedConfig['css']>().toEqualTypeOf<Required<CssOptions>>()
expectTypeOf<ResolvedConfig['i18n']>().toEqualTypeOf<ResolvedI18n | undefined>()
expectTypeOf<ResolvedConfig['api']>().toEqualTypeOf<ResolvedApi>()
// @ts-expect-error the stage is a known one
loadConfig('.', 'staging')

// Asset paths and images.
expectTypeOf(underAssets).toEqualTypeOf<(assetsPrefix: string, url: string) => string>()
expectTypeOf(resolveAssetsPrefix).toEqualTypeOf<(value?: string) => string>()
expectTypeOf(resolveImages('.')).toEqualTypeOf<ResolvedConfig['images']>()
expectTypeOf(resolveImages).parameter(0).toBeString()

defineConfig({ types: { generate: [['bun', 'run', 'schema']], inputs: ['schema.json'] } })
// @ts-expect-error A generator always names an executable.
defineConfig({ types: { generate: [[]] } })
// @ts-expect-error Shell strings are not argument arrays.
defineConfig({ types: { generate: ['bun run schema'] } })

defineConfig({
  data: {
    db: { driver: { rust: 'local_store::db' } },
    kvs: { cache: { driver: { rust: 'local_store::make_cache' } }, other: { driver: 'memory' } },
    files: { driver: { rust: 'local_store::files' } },
  },
})
// @ts-expect-error native driver factories are paths, never functions
defineConfig({ data: { db: { driver: { rust: () => null } } } })
// @ts-expect-error a native driver has no built-in filesystem settings
defineConfig({ data: { db: { driver: { rust: 'local_store::db' }, path: 'db.sqlite' } } })

defineConfig({ server: { limits: { requests: 50, connections: 5000 } } })
// @ts-expect-error the limits of a server are numbers
defineConfig({ server: { limits: { requests: 'auto' } } })
