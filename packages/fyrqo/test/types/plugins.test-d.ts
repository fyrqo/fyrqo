// Type tests of the plugin API (RFC 0031) in `fyrqo/server`, `fyrqo/router` and `fyrqo/test`. Type-checked by
// `bun run typecheck`, never run. With an app's plugins written down, `ctx` and `rules` follow them: the fixture
// `test/cli/fixtures/plugin-app` checks that with tsc (`test/cli/plugins.test.ts`).
import { expectTypeOf } from 'bun:test'
import { s } from 'fyrqo/openapi'
import {
  type BuiltinRules,
  type PluginRegistry,
  type PluginTypes,
  type PluginContext as RouterPluginContext,
  type PluginRules as RouterPluginRules,
  type PluginValues as RouterPluginValues,
  type Rules as RouterRules,
  withPluginValues,
} from 'fyrqo/router'
import {
  definePlugin,
  type Plugin,
  type PluginBuild,
  type PluginBuildInfo,
  type PluginContext,
  type PluginRoute,
  type PluginRules,
  type PluginRust,
  type PluginSpec,
  type PluginValues,
  type RequestContext,
  type RuleSchema,
  type Rules,
  type RunningApp,
} from 'fyrqo/server'
import { type PluginConformanceOptions, pluginConformance } from 'fyrqo/test'

const tenant = definePlugin({
  name: 'tenant',
  rules: s.object({ required: s.boolean() }),
  derive: (ctx) => ({ tenant: ctx.request.headers.get('x-tenant') ?? 'public' }),
  before: (ctx, rule) => {
    // Its own `derive` is on `ctx`, its rule is its schema's output.
    expectTypeOf(ctx.tenant).toEqualTypeOf<string>()
    expectTypeOf(rule).toEqualTypeOf<{ required: boolean } | undefined>()
  },
  routes: { '/_tenant': (ctx) => Response.json({ tenant: ctx.tenant }) },
  rust: { plugin: 'my_crate::tenant', options: { header: 'x-tenant' } },
})
const audit = definePlugin({ name: 'audit', derive: () => ({ auditor: 'x' }) })

// definePlugin: the name, what `derive` adds and the rule's type travel with the plugin.
expectTypeOf(definePlugin).returns.toExtend<Plugin>()
expectTypeOf<Plugin>().toHaveProperty('name').toEqualTypeOf<string>()
expectTypeOf(tenant).toExtend<Plugin<'tenant', { tenant: string }, { required: boolean }>>()
expectTypeOf(tenant.name).toEqualTypeOf<'tenant'>()
// @ts-expect-error a plugin has a name
definePlugin({})

// What a list of plugins adds to ctx, and its rule keys.
type Both = typeof tenant | typeof audit
expectTypeOf<PluginValues<Both>>().toEqualTypeOf<{ tenant: string } & { auditor: string }>()
expectTypeOf<PluginValues<never>>().toEqualTypeOf<unknown>()
expectTypeOf<RouterPluginValues<typeof tenant>>().toEqualTypeOf<{ tenant: string }>()
expectTypeOf<PluginRules<typeof tenant>>().toEqualTypeOf<{
  tenant?: { required: boolean } | null
}>()
expectTypeOf<RouterPluginRules<typeof tenant>>().toHaveProperty('tenant')
export const off: PluginRules<typeof tenant> = { tenant: null }
// @ts-expect-error `audit` has no rules key here: it isn't in the list
export const notListed: PluginRules<typeof tenant> = { audit: {} }
// @ts-expect-error `required` is a boolean
export const wrongRule: PluginRules<typeof tenant> = { tenant: { required: 'yes' } }
// Without plugins written down, the built-in keys alone: a key no installed plugin has is an error.
expectTypeOf<Rules>().toEqualTypeOf<BuiltinRules>()
expectTypeOf<BuiltinRules>().toHaveProperty('cache')
expectTypeOf<BuiltinRules>().not.toHaveProperty('tenant')
expectTypeOf<PluginRules>().toEqualTypeOf<Record<never, never>>()
// @ts-expect-error `tenant` is no rule while no plugin is installed
export const notInstalled: Rules = { tenant: {} }
expectTypeOf<RouterRules>().toEqualTypeOf<Rules>()
// biome-ignore lint/complexity/noBannedTypes: empty until `fyrqo sync` writes the app's plugins down.
expectTypeOf<PluginRegistry>().toEqualTypeOf<{}>()
expectTypeOf<PluginTypes<'a', { a: 1 }, string>>().toHaveProperty('~types')

// The context a plugin's hooks get: the app's own, without other plugins' values.
expectTypeOf<PluginContext>().toHaveProperty('request').toEqualTypeOf<Request>()
expectTypeOf<RouterPluginContext>().toEqualTypeOf<PluginContext>()
// The context typed with the plugins' values (none here): the one place the framework states them.
expectTypeOf(withPluginValues({ a: 1 })).toEqualTypeOf<{ a: number }>()
expectTypeOf<PluginContext>().toHaveProperty('locals')
expectTypeOf<RequestContext>().toHaveProperty('request').toEqualTypeOf<Request>()

// The parts of a spec.
expectTypeOf<PluginSpec<'a', object, undefined>>().toHaveProperty('name').toEqualTypeOf<'a'>()
expectTypeOf<RuleSchema>().toHaveProperty('~standard')
expectTypeOf<RunningApp>().toHaveProperty('env').toEqualTypeOf<Readonly<Record<string, unknown>>>()
expectTypeOf<RunningApp>().toHaveProperty('kv')
expectTypeOf<PluginRust>().toEqualTypeOf<{ plugin: string; options?: unknown }>()
expectTypeOf<PluginBuildInfo>().toEqualTypeOf<{
  root: string
  runtime: 'ts' | 'rust'
  dev: boolean
}>()
expectTypeOf<PluginBuild>().toHaveProperty('files')
expectTypeOf<PluginRoute<PluginContext>>().toExtend<object>()
export const handlers: PluginRoute<PluginContext> = {
  GET: () => new Response(''),
  POST: () => new Response(''),
}
// @ts-expect-error methods are GET, POST, PUT, PATCH, DELETE and OPTIONS
export const badMethod: PluginRoute<PluginContext> = { FETCH: () => new Response('') }

// fyrqo/test: the conformance checks of a plugin.
expectTypeOf(pluginConformance).parameter(0).toEqualTypeOf<Plugin>()
expectTypeOf(pluginConformance).returns.toEqualTypeOf<
  { name: string; run: () => Promise<void> }[]
>()
expectTypeOf<PluginConformanceOptions>().toHaveProperty('rule').toEqualTypeOf<unknown>()
pluginConformance(tenant, { rule: { required: true }, invalidRule: { required: 'x' } })
