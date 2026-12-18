// Type tests of `fyrqo/plugins` (RFC 0031 §1): the built-in plugins, listed in `plugins` like any other. Type-checked
// by `bun run typecheck`, never run.
import { expectTypeOf } from 'bun:test'
import { defineConfig } from 'fyrqo/config'
import {
  apiDocs,
  type BuiltinPlugin,
  type CachePluginOptions,
  cache,
  compression,
  cors,
  etag,
  health,
  idempotency,
  logs,
  metrics,
  openapi,
  profile,
  rateLimit,
  requestId,
  securityHeaders,
  sessions,
  telemetry,
} from 'fyrqo/plugins'
import { definePlugin, type PluginRules, type PluginValues } from 'fyrqo/server'

// Each takes the options of the config key it replaces, and says its name in its type.
expectTypeOf(cors({ origins: ['https://app.example.com'], credentials: true })).toMatchTypeOf<
  BuiltinPlugin<'cors'>
>()
// @ts-expect-error: `origins` is required, as in `backend.cors`.
cors({})
expectTypeOf(rateLimit({ '/api/*': { limit: 100, window: 60 } }).name).toEqualTypeOf<'rateLimit'>()
// @ts-expect-error: a limit needs its window.
rateLimit({ '/login': { limit: 5 } })
expectTypeOf(cache).parameter(0).toEqualTypeOf<CachePluginOptions | undefined>()
expectTypeOf(cache({ cdn: { host: 'cloudflare' } }).options).toEqualTypeOf<CachePluginOptions>()
expectTypeOf(compression({ minBytes: 1024 }).name).toEqualTypeOf<'compression'>()
expectTypeOf(etag).parameters.toEqualTypeOf<[]>()
expectTypeOf(securityHeaders({ preset: 'strict' }).name).toEqualTypeOf<'securityHeaders'>()
// @ts-expect-error: not a preset.
securityHeaders({ preset: 'loose' })

// The options are read-only once made: the build reads them, nothing else.
const made = etag()
// @ts-expect-error: read-only.
made.name = 'cors'

// A built-in is its name and its options, nothing else: no hooks a plugin could put in its place.
expectTypeOf<BuiltinPlugin>().toHaveProperty('options')
expectTypeOf<keyof BuiltinPlugin>().toEqualTypeOf<'name' | 'options' | '~types'>()
expectTypeOf<CachePluginOptions>().toHaveProperty('cdn')

// Next to the app's own plugins, a built-in adds no `ctx` value and no rule key, and keeps theirs typed (only `tenant` here).
const tenant = definePlugin({ name: 'tenant', derive: () => ({ tenant: 'acme' }) })
type Listed = typeof tenant | ReturnType<typeof cors> | ReturnType<typeof etag>
expectTypeOf<PluginValues<Listed>>().toHaveProperty('tenant').toEqualTypeOf<string>()
expectTypeOf<keyof PluginRules<Listed>>().toEqualTypeOf<'tenant'>()

// Listed in `plugins` next to the app's own.
defineConfig({ plugins: [cors({ origins: ['*'] }), rateLimit(), cache(), compression(), etag()] })

expectTypeOf(sessions().name).toEqualTypeOf<'sessions'>()
expectTypeOf(idempotency().name).toEqualTypeOf<'idempotency'>()
expectTypeOf(openapi().name).toEqualTypeOf<'openapi'>()
expectTypeOf(apiDocs().name).toEqualTypeOf<'apiDocs'>()
expectTypeOf(health().name).toEqualTypeOf<'health'>()
expectTypeOf(metrics().name).toEqualTypeOf<'metrics'>()
expectTypeOf(profile().name).toEqualTypeOf<'profile'>()
expectTypeOf(telemetry().name).toEqualTypeOf<'telemetry'>()
expectTypeOf(logs().name).toEqualTypeOf<'logs'>()
expectTypeOf(requestId().name).toEqualTypeOf<'requestId'>()
// @ts-expect-error A config value cannot ship a store instance.
sessions({ store: {} })
// @ts-expect-error Host plugins accept only serializable options.
logs({ write: () => {} })
