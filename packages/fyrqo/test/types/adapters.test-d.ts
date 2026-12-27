// Type tests of the adapters, the Tauri target, `fyrqo/cloudflare` and `fyrqo/framework-sizes` (RFC 0020).
// Type-checked by `bun run typecheck`, never run. Every adapter's result is an `Adapter` the config takes.
import { expectTypeOf } from 'bun:test'
import { awsLambdaAdapter } from 'fyrqo/adapters/aws-lambda'
import {
  type BunAdapterOptions,
  type AdapterContextLike as BunContext,
  bunAdapter,
} from 'fyrqo/adapters/bun'
import {
  type CloudflareAdapterOptions,
  cloudflareAdapter,
  type DevPlatformContext,
  type DevPlatformHandle,
  type TypesContext,
} from 'fyrqo/adapters/cloudflare'
import { configure, type PlatformContext, platformContext } from 'fyrqo/adapters/cloudflare/runtime'
import { type DenoAdapterOptions, denoAdapter } from 'fyrqo/adapters/deno'
import { netlifyAdapter } from 'fyrqo/adapters/netlify'
import { type NodeAdapterOptions, nodeAdapter } from 'fyrqo/adapters/node'
import {
  dockerfile,
  type RustAdapterOptions,
  type AdapterContextLike as RustContext,
  rustAdapter,
} from 'fyrqo/adapters/rust'
import {
  fileFor,
  notWritten,
  type StaticAdapterOptions,
  staticAdapter,
} from 'fyrqo/adapters/static'
import {
  type AdapterContext,
  bundle,
  checkOutputFiles,
  type HeadersContext,
  headerRoutes,
  headersFile,
  type NativeRenderJob,
  type OutputFile,
  remotePattern,
  remoteRegex,
  renderNative,
  staticPathRules,
  writeHeaders,
} from 'fyrqo/adapters/utils'
import { type VercelAdapterOptions, vercelAdapter } from 'fyrqo/adapters/vercel'
import {
  type PlatformContext as CloudflarePlatformContext,
  platformContext as cloudflarePlatformContext,
} from 'fyrqo/cloudflare'
import { type Adapter, defineConfig } from 'fyrqo/config'
import {
  type ContentScript,
  type ExtensionBrowser,
  type ExtensionOptions,
  type ExtensionPages,
  extension,
  type ManifestMembers,
  type ManifestValue,
} from 'fyrqo/extension'
import { type MountOptions, mount } from 'fyrqo/extension/client'
import { BUDGETS, measureSizes, type Size } from 'fyrqo/framework-sizes'
import type { IpcTransport } from 'fyrqo/realtime'
import type * as router from 'fyrqo/router'
import { type TauriOptions, tauri } from 'fyrqo/tauri'
import {
  type BackButtonOptions,
  handleBackButton,
  type InstallOptions,
  installTauri,
  isEmbedded,
  tauriTransport,
} from 'fyrqo/tauri/client'

// Every adapter is an Adapter, and the config takes it.
expectTypeOf(awsLambdaAdapter()).toExtend<Adapter>()
expectTypeOf(bunAdapter()).toExtend<Adapter>()
expectTypeOf(cloudflareAdapter()).toExtend<Adapter>()
expectTypeOf(denoAdapter()).toExtend<Adapter>()
expectTypeOf(netlifyAdapter()).toExtend<Adapter>()
expectTypeOf(nodeAdapter()).toExtend<Adapter>()
expectTypeOf(rustAdapter()).toExtend<Adapter>()
expectTypeOf(staticAdapter()).toExtend<Adapter>()
expectTypeOf(vercelAdapter()).toExtend<Adapter>()
expectTypeOf(tauri()).toExtend<Adapter>()
export const config = defineConfig({ adapter: cloudflareAdapter({ target: 'workers' }) })

// Which runtimes each deploys.
expectTypeOf(rustAdapter().runtimes).toEqualTypeOf<['rust']>()
expectTypeOf(staticAdapter().runtimes).toEqualTypeOf<['ts', 'rust']>()
expectTypeOf(cloudflareAdapter().runtimes).toEqualTypeOf<['ts', 'rust']>()
expectTypeOf(tauri().runtimes).toEqualTypeOf<['ts', 'rust']>()
expectTypeOf(bunAdapter().serverTarget).toEqualTypeOf<'bun'>()
expectTypeOf(vercelAdapter().serverTarget).toEqualTypeOf<'browser'>()

// Options.
expectTypeOf(bunAdapter).parameter(0).toEqualTypeOf<BunAdapterOptions | undefined>()
expectTypeOf<BunAdapterOptions>().toEqualTypeOf<{ out?: string }>()
expectTypeOf<BunContext>().toExtend<{ outDir: string; clientDir: string; serverEntry: string }>()
expectTypeOf<CloudflareAdapterOptions['target']>().toEqualTypeOf<'workers' | 'pages' | undefined>()
// @ts-expect-error Cloudflare targets Workers or Pages
cloudflareAdapter({ target: 'lambda' })
expectTypeOf<DenoAdapterOptions>().toEqualTypeOf<{ dir?: string }>()
expectTypeOf<NodeAdapterOptions>().toEqualTypeOf<{ dir?: string }>()
expectTypeOf<VercelAdapterOptions>().toEqualTypeOf<{
  regions?: string[]
  isr?: { origin: string; pages: Record<string, number>; runtime?: `nodejs${number}.x` }
}>()
expectTypeOf<RustAdapterOptions>().toEqualTypeOf<{
  docker?: false | { image?: string; port?: number; user?: string; bun?: string }
}>()
expectTypeOf<RustContext>().toExtend<{ outDir: string; log: (message: string) => void }>()
expectTypeOf<StaticAdapterOptions>().toExtend<{
  dir?: string
  origin?: string
  localeWorker?: boolean
}>()
expectTypeOf(extension()).toExtend<Adapter>()
expectTypeOf(extension().runtimes).toEqualTypeOf<['ts']>()
expectTypeOf<ExtensionBrowser>().toEqualTypeOf<'chrome' | 'firefox'>()
expectTypeOf<keyof ExtensionPages>().toEqualTypeOf<
  'popup' | 'options' | 'sidePanel' | 'newTab' | 'devtools'
>()
expectTypeOf<ContentScript>().toExtend<{ entry: string; matches: readonly string[] }>()
expectTypeOf<ExtensionOptions['firefox']>().toEqualTypeOf<ManifestMembers | undefined>()
expectTypeOf<ManifestMembers[string]>().toEqualTypeOf<ManifestValue | undefined>()
expectTypeOf<ManifestValue>().toExtend<string | number | boolean | null | object>()
expectTypeOf(mount).returns.toEqualTypeOf<() => void>()
expectTypeOf<MountOptions>().toEqualTypeOf<{ parent?: Element; css?: string }>()
expectTypeOf<TauriOptions>().toEqualTypeOf<{ dir?: string; tauriDir?: string }>()
// @ts-expect-error the Docker port is a number
rustAdapter({ docker: { port: '8080' } })

// The Cloudflare adapter's tools.
expectTypeOf(cloudflareAdapter().types).toEqualTypeOf<(ctx: TypesContext) => Promise<void>>()
expectTypeOf(cloudflareAdapter().devPlatform).toEqualTypeOf<
  (ctx: DevPlatformContext) => Promise<DevPlatformHandle | undefined>
>()
expectTypeOf<TypesContext>().toExtend<{ root: string; log: (message: string) => void }>()
expectTypeOf<DevPlatformContext>().toExtend<{ root: string }>()
expectTypeOf<DevPlatformHandle>().toExtend<{
  platform: Record<string, unknown>
  files: string[]
  dispose: () => Promise<void>
}>()

// The Worker's runtime: ctx.kv and ctx.db for queue, cron and Durable Object code.
interface Env {
  DB: unknown
}
expectTypeOf(platformContext({ DB: 1 }, { waitUntil() {} })).toEqualTypeOf<
  PlatformContext<{ DB: number }, { waitUntil(): void }>
>()
expectTypeOf<PlatformContext<Env, undefined>['platform']>().toEqualTypeOf<{
  env: Env
  ctx: undefined
}>()
expectTypeOf<PlatformContext<Env, undefined>['kv']>().toEqualTypeOf<router.RequestContext['kv']>()
expectTypeOf(configure).returns.toBeVoid()
// @ts-expect-error the env is an object
platformContext('env')
// `fyrqo/cloudflare` is the same runtime.
expectTypeOf(cloudflarePlatformContext).toEqualTypeOf(platformContext)
expectTypeOf<CloudflarePlatformContext<Env, undefined>>().toEqualTypeOf<
  PlatformContext<Env, undefined>
>()

// The static adapter's helpers.
expectTypeOf(fileFor).toEqualTypeOf<typeof router.fileFor>()
expectTypeOf(notWritten).toEqualTypeOf<
  (routes: readonly router.RouteDef[]) => { route: string; why: string }[]
>()
// The Rust adapter's Dockerfile.
expectTypeOf(dockerfile).toEqualTypeOf<
  (
    binary: string,
    image: string,
    port: number,
    user?: string,
    beside?: { packages: boolean; bun: string },
  ) => string
>()

// The helpers adapters share.
expectTypeOf<AdapterContext>().toExtend<HeadersContext>()
expectTypeOf<HeadersContext['immutable']>().toEqualTypeOf<
  { prefix: string; cacheControl: string } | undefined
>()
expectTypeOf<AdapterContext>().toExtend<{ root: string; outDir: string; serverEntry: string }>()
expectTypeOf(remotePattern('https://cms.example.com/**')).toEqualTypeOf<{
  protocol: string
  hostname: string
  port: string
  pathname: string
}>()
expectTypeOf(remoteRegex).toEqualTypeOf<(pattern: string) => string>()
expectTypeOf(bundle).parameter(4).toEqualTypeOf<'node' | 'browser' | 'bun'>()
expectTypeOf(bundle).returns.toEqualTypeOf<Promise<void>>()
expectTypeOf(headerRoutes).returns.toEqualTypeOf<
  { src: string; headers: Record<string, string>; continue: true }[]
>()
expectTypeOf(headersFile).toEqualTypeOf<(ctx?: HeadersContext) => string>()
expectTypeOf(writeHeaders).toEqualTypeOf<(out: string, ctx?: HeadersContext) => void>()
expectTypeOf(staticPathRules).returns.toEqualTypeOf<string[]>()
expectTypeOf(renderNative).parameter(3).toEqualTypeOf<readonly NativeRenderJob[]>()
expectTypeOf<NativeRenderJob>().toEqualTypeOf<{
  path: string
  file: string
  page: boolean
  anyStatus?: boolean
  headers?: Record<string, string>
}>()
expectTypeOf(checkOutputFiles).toEqualTypeOf<(files: readonly OutputFile[], dir?: string) => void>()
expectTypeOf<OutputFile>().toEqualTypeOf<{ file: string; owner: string }>()

// Tauri in the app: the IPC transport and the back button.
expectTypeOf(tauriTransport).toEqualTypeOf<IpcTransport>()
expectTypeOf(isEmbedded).toEqualTypeOf<() => boolean>()
expectTypeOf(installTauri).toEqualTypeOf<(options?: InstallOptions) => void>()
expectTypeOf(handleBackButton).toEqualTypeOf<(options?: BackButtonOptions) => Promise<() => void>>()
expectTypeOf<BackButtonOptions>().toEqualTypeOf<{ atRoot?: 'exit' | (() => void) }>()
expectTypeOf<InstallOptions>().toEqualTypeOf<{
  ipc?: boolean
  backButton?: BackButtonOptions | false
}>()
// @ts-expect-error at the root, exit or a function
handleBackButton({ atRoot: 'close' })

// The client runtime's size budgets, by bundle.
expectTypeOf(BUDGETS.runtime).toBeNumber()
expectTypeOf<keyof typeof BUDGETS>().toExtend<string>()
expectTypeOf(measureSizes).toEqualTypeOf<() => Promise<Size[]>>()
expectTypeOf<Size>().toEqualTypeOf<{
  name: keyof typeof BUDGETS
  min: number
  gzip: number
  brotli: number
  budget: number
}>()
// @ts-expect-error a size names a budgeted bundle
export const unknownBundle: Size['name'] = 'nope'
