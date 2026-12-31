// Type tests of services (RFC 0031 §3): `defineService` in `fyrqo/server`, `services` in `fyrqo/config`, `Services`
// and `ServiceApi` in `fyrqo/client`, `start` in `fyrqo/serve`. Type-checked by `bun run typecheck`, never run.
// examples/services checks the generated `Services` with tsc too.
import { expectTypeOf } from 'bun:test'
import { createClient, type ServiceApi, type Services } from 'fyrqo/client'
import {
  type ServiceOptions as ConfigServiceOptions,
  defineConfig,
  type FormConfig,
  type FyrqoConfig,
  type Isolation,
  type ServiceConfig,
} from 'fyrqo/config'
import { route, s } from 'fyrqo/openapi'
import { type Running, type StartOptions, start } from 'fyrqo/serve'
import { definePlugin, defineService, json, type ServiceOptions } from 'fyrqo/server'

const stamp = definePlugin({ name: 'stamp' })

// A start file: its folders, hooks and plugins, and any other option of an app.
const billing = defineService({
  routes: './routes',
  hooks: './hooks.ts',
  plugins: [stamp],
  api: { openapi: { enabled: true } },
  backend: { crate: './crate' },
})
expectTypeOf(billing).toExtend<ServiceOptions>()
// The same type in `fyrqo/config`, beside the entries that name start files.
expectTypeOf<ConfigServiceOptions>().toEqualTypeOf<ServiceOptions>()
expectTypeOf<ServiceOptions['hooks']>().toEqualTypeOf<string | undefined>()
// Its plugins keep their own types, for `fyrqo sync`.
expectTypeOf(billing.plugins).toExtend<readonly [typeof stamp] | undefined>()
expectTypeOf(
  defineService({ routes: { dir: './api', checkIds: 'warn' } }),
).toExtend<ConfigServiceOptions>()
// What the config decides is not a start file's: its port, its output, the list of services.
// @ts-expect-error the port is the config entry's
defineService({ port: 3001 })
// @ts-expect-error services are the config's
defineService({ services: {} })

// The config's entries: the start file, and what the deployment decides.
const entry: ServiceConfig = {
  entry: 'services/billing/server.ts',
  port: 3001,
  host: '127.0.0.1',
  tls: true,
  runtime: 'rust',
  routes: { exclude: ['/internal'] },
  env: { server: { BILLING_KEY: { required: true } } },
  hosts: ['billing.localhost'],
  isolation: 'error',
}
expectTypeOf<ServiceConfig['entry']>().toEqualTypeOf<string | undefined>()
expectTypeOf<ServiceConfig['into']>().toEqualTypeOf<string | undefined>()
expectTypeOf<ServiceConfig['isolation']>().toEqualTypeOf<Isolation | undefined>()
expectTypeOf<Isolation>().toEqualTypeOf<'error' | 'warn' | 'off'>()
expectTypeOf(
  defineConfig({ services: { billing: entry }, isolation: 'warn', dev: { servicePorts: true } }),
).toExtend<FyrqoConfig>()
expectTypeOf(
  defineConfig({
    services: {
      billing: {
        port: 3001,
        routes: { include: ['/api'] },
        backend: { cors: false },
        plugins: [{ name: 'billing' }],
        i18n: false,
      },
    },
  }),
).toExtend<FyrqoConfig>()
// @ts-expect-error outputs belong to the workspace
const misplaced: ServiceConfig = { outDir: '../oops' }
void misplaced

// `Services['billing']`, as `fyrqo sync` writes it: each endpoint's params and module.
const getInvoice = route(
  { params: s.object({ id: s.string() }), responses: { 200: s.object({ cents: s.number() }) } },
  async (ctx) => json({ cents: Number(ctx.params.id) }),
)
/** Without a schema for its params: they are the path's. */
const payInvoice = route({ body: s.object({ cents: s.number() }) }, async () =>
  json({ paid: true }),
)
const listInvoices = route({ responses: { 200: s.object({ cents: s.number() }) } }, async () =>
  json({ cents: 5 }),
)
type Billing = ServiceApi<{
  '/invoices/[id]': {
    params: { id: string }
    endpoint: { GET: typeof getInvoice; POST: typeof payInvoice }
  }
  '/of/[[year]]': {
    params: { year?: string }
    endpoint: { GET: typeof listInvoices; POST: () => Promise<Response> }
  }
  '/health': { params: Record<string, never>; endpoint: { GET: () => Promise<Response> } }
  '/about': { params: Record<string, never> }
}>
expectTypeOf<keyof ServiceApi<{ '/a': { params: Record<string, never> } }>>().toEqualTypeOf<never>()
expectTypeOf<keyof Billing>().toEqualTypeOf<'/invoices/[id]' | '/of/[[year]]' | '/health'>()
const client = createClient<Billing>({ baseUrl: 'http://billing' })
expectTypeOf(client.get('/invoices/[id]', { params: { id: '1' } })).resolves.toEqualTypeOf<{
  cents: number
}>()
// @ts-expect-error its params are required
client.get('/invoices/[id]')
expectTypeOf(
  client.post('/invoices/[id]', { params: { id: '1' }, body: { cents: 5 } }),
).resolves.toEqualTypeOf<{ paid: boolean }>()
// @ts-expect-error there too
client.post('/invoices/[id]', { body: { cents: 5 } })
// `[[year]]` may be left out, and then the call needs nothing more.
client.get('/of/[[year]]')
client.get('/of/[[year]]', { params: { year: '2026' }, timeout: 100 })
client.post('/of/[[year]]')

// What `json()` sends arrives as JSON: the types of the client say so, with and without `route()`.
type Json = string | number | boolean | null | Json[] | { [key: string]: Json }
interface List extends Array<Json> {}
interface Note {
  id: number & { readonly brand: 'note' }
  at: Date
  edits?: { at: Date | null; by: string }[]
  place: [x: number, on: Date]
  tags: Set<string>
  total: bigint | null
  price: { toJSON(): { cents: number; at: Date } }
  open: () => void
  meta: Json
  list: List
  within: Note[]
  found: (Note | undefined)[]
  first: [on: Date | undefined, how: () => void]
  anything: unknown
}
const note = async () => json({} as Note)
const wire =
  createClient<
    ServiceApi<{
      '/plain': { params: Record<string, never>; endpoint: { GET: typeof note } }
      '/typed': { params: Record<string, never>; endpoint: { GET: ReturnType<typeof typed> } }
    }>
  >()
const typed = () => route({}, note)
interface Arrived {
  id: number & { readonly brand: 'note' }
  at: string
  edits?: { at: string | null; by: string }[]
  place: [x: number, on: string]
  tags: Record<never, never>
  total: null
  price: { cents: number; at: string }
  open: undefined
  meta: Json
  list: Json[]
  within: Arrived[]
  found: (Arrived | null)[]
  first: [on: string | null, how: null]
  anything: unknown
}
expectTypeOf(wire.get('/plain')).resolves.toExtend<Arrived>()
expectTypeOf(wire.get('/typed')).resolves.toExtend<Arrived>()
const arrived = await wire.get('/plain')
// @ts-expect-error a string, not a Date
arrived.at.getTime()
// @ts-expect-error a Set arrives as {}
void arrived.tags.size
// @ts-expect-error but it is a string
client.get('/of/[[year]]', { params: { year: 2026 } })
// @ts-expect-error a page is no endpoint
client.get('/about')
// What `fyrqo sync` augments: an interface of service names, empty until it does.
expectTypeOf<Services>().toBeObject()

// `start()`: a built service, launched from the app's own code.
expectTypeOf(start).parameter(0).toEqualTypeOf<string>()
expectTypeOf(start).parameter(1).toEqualTypeOf<StartOptions | undefined>()
expectTypeOf<StartOptions['dist']>().toEqualTypeOf<string | undefined>()
expectTypeOf(
  start('billing', { dist: 'dist', argv: ['--port', '4000'] }),
).resolves.toEqualTypeOf<Running>()
expectTypeOf<Running['stop']>().toEqualTypeOf<() => Promise<void>>()

import {
  type DeploymentCheckpoint,
  type DeploymentStage,
  type DeploymentState,
  defineDeploymentState,
} from 'fyrqo/server'

expectTypeOf(defineDeploymentState).parameter(0).toEqualTypeOf<DeploymentState>()
expectTypeOf<DeploymentState['begin']>()
  .parameter(0)
  .toEqualTypeOf<Readonly<DeploymentCheckpoint>>()
expectTypeOf<DeploymentState['begin']>().returns.toEqualTypeOf<Promise<DeploymentStage>>()
expectTypeOf<DeploymentStage['seal']>().returns.toEqualTypeOf<Promise<void>>()
expectTypeOf<DeploymentCheckpoint['bytes']>().toBeNumber()

import { type DeploymentEvent, type DeploymentReport, defineDeploymentPeer } from 'fyrqo/server'

expectTypeOf<DeploymentEvent['slot']>().toEqualTypeOf<'blue' | 'green'>()
expectTypeOf<DeploymentReport['sequence']>().toEqualTypeOf<number | undefined>()
expectTypeOf(defineDeploymentPeer).returns.toEqualTypeOf<(request: Request) => Promise<Response>>()

// The forms of an app: the options of a named app over the app's own, but no source of their own.
const desktop: FormConfig = { runtime: 'rust', routes: { exclude: ['/admin'] }, plugins: [stamp] }
expectTypeOf<FormConfig>().toExtend<ServiceConfig>()
expectTypeOf<ServiceConfig['forms']>().toEqualTypeOf<Record<string, FormConfig> | undefined>()
expectTypeOf(
  defineConfig({ services: { store: { srcDir: 'src/store', forms: { web: {}, desktop } } } }),
).toExtend<FyrqoConfig>()
// Their plugins keep their own types too, for `fyrqo sync`.
const formed = defineConfig({ forms: { web: { plugins: [stamp] } } })
expectTypeOf<NonNullable<typeof formed.forms>['web']['plugins'][0]>().toEqualTypeOf<typeof stamp>()
// @ts-expect-error a form has the source of its app
defineConfig({ forms: { web: { srcDir: 'src/web' } } })
// @ts-expect-error a form has no forms
defineConfig({ services: { store: { forms: { web: { forms: {} } } } } })
