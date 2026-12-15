// Type tests of security schemes, versions and deprecation (RFC 0019 step 9, RFC 0020): `route()`'s `security`,
// `deprecated` and `sunset`, `ApiSecuritySchemes` and `SecurityName` of `fyrqo/openapi`, `credentials`, `AuthHook`,
// `AuthScheme` and `ClientAuth` of `fyrqo/client`, `api.security`, `api.defaultSecurity` and `api.version` of
// `fyrqo/config`. Type-checked by `bun run typecheck`, never run.
import { expectTypeOf } from 'bun:test'
import {
  type AuthHook,
  type AuthScheme,
  type ClientAuth,
  type ClientOptions,
  type ClientRequest,
  createClient,
  credentials,
} from 'fyrqo/client'
import type { FyrqoConfig } from 'fyrqo/config'
import {
  type ApiSecuritySchemes,
  type OpenApiOptions,
  type OperationEntry,
  operationSchemas,
  type RouteSpec,
  route,
  type SecurityName,
  undeclaredSchemes,
} from 'fyrqo/openapi'

// No `fyrqo sync` here: no scheme is named, so any string goes (an app's generated types narrow it).
expectTypeOf<keyof ApiSecuritySchemes>().toEqualTypeOf<never>()
expectTypeOf<SecurityName>().toEqualTypeOf<string>()
expectTypeOf<RouteSpec['security']>().toEqualTypeOf<readonly string[] | undefined>()
route({ security: ['bearer'] }, () => new Response())
route({ security: [] }, () => new Response())
// @ts-expect-error a scheme name is a string
route({ security: [1] }, () => new Response())
// @ts-expect-error `security` is a list of names
route({ security: 'bearer' }, () => new Response())

// `deprecated`: `true`, or since when (a Date or an ISO date); `sunset`: when it goes away.
expectTypeOf<RouteSpec['deprecated']>().toEqualTypeOf<boolean | Date | string | undefined>()
expectTypeOf<RouteSpec['sunset']>().toEqualTypeOf<Date | string | undefined>()
route({ deprecated: true }, () => new Response())
route({ deprecated: new Date('2026-12-01'), sunset: '2027-06-30' }, () => new Response())
// @ts-expect-error a sunset is a date, not a flag
route({ sunset: true }, () => new Response())
// @ts-expect-error a deprecation date is a Date or a string, not a number
route({ deprecated: 1_796_083_200 }, () => new Response())

// The document's default security.
expectTypeOf<OpenApiOptions['defaultSecurity']>().toEqualTypeOf<readonly string[] | undefined>()
expectTypeOf(undeclaredSchemes).returns.toEqualTypeOf<string[]>()
// An `operations.json` entry: what the Rust runtime enforces of a route's spec, beside its schemas.
expectTypeOf<OperationEntry['security']>().toEqualTypeOf<string[] | undefined>()
expectTypeOf<OperationEntry['deprecation']>().toEqualTypeOf<string | undefined>()
expectTypeOf<OperationEntry['sunset']>().toEqualTypeOf<string | undefined>()
expectTypeOf(operationSchemas).returns.toEqualTypeOf<Record<string, OperationEntry>>()

// The client: `credentials(hook)` is a `ClientAuth` for `auth`; the hook answers a scheme with a credential.
expectTypeOf<AuthScheme>().toEqualTypeOf<
  | { type: 'http'; scheme: string }
  | { type: 'apiKey'; in: 'header' | 'query' | 'cookie'; name: string }
>()
expectTypeOf<AuthHook>().parameter(0).toEqualTypeOf<AuthScheme>()
expectTypeOf<ReturnType<AuthHook>>().toEqualTypeOf<
  string | null | undefined | Promise<string | null | undefined>
>()
expectTypeOf(credentials).parameter(0).toEqualTypeOf<AuthHook>()
expectTypeOf(credentials(() => 'token')).toEqualTypeOf<ClientAuth>()
expectTypeOf<ClientOptions['auth']>().toEqualTypeOf<ClientAuth | undefined>()
expectTypeOf<ClientAuth['add']>().parameters.toEqualTypeOf<[ClientRequest, string]>()
expectTypeOf<ClientAuth['challenge']>().returns.toEqualTypeOf<boolean | Promise<boolean>>()
createClient({ auth: credentials(async (s) => (s.type === 'http' ? 'token' : undefined)) })
// @ts-expect-error `auth` takes `credentials(hook)`, not the hook itself
createClient({ auth: () => 'token' })
// @ts-expect-error a credential is a string
credentials(() => 42)

// The config: schemes by name, the default, and versions by header.
type Api = NonNullable<FyrqoConfig['api']>
expectTypeOf<Api['defaultSecurity']>().toEqualTypeOf<string[] | undefined>()
expectTypeOf<Api['securityCheck']>().toEqualTypeOf<'enforce' | 'document' | undefined>()
expectTypeOf<NonNullable<Api['version']>>().toEqualTypeOf<{
  header: string
  path?: string
  default?: string
}>()
const config: FyrqoConfig = {
  api: {
    security: { bearer: { type: 'http', scheme: 'bearer' } },
    defaultSecurity: ['bearer'],
    securityCheck: 'enforce',
    version: { header: 'Api-Version', default: '1' },
  },
}
expectTypeOf(config).toExtend<FyrqoConfig>()
// @ts-expect-error a security scheme has a type
const untyped: FyrqoConfig = { api: { security: { bearer: { scheme: 'bearer' } } } }
// @ts-expect-error `securityCheck` is 'enforce' or 'document'
const loose: FyrqoConfig = { api: { securityCheck: 'strict' } }
// @ts-expect-error a version needs the header that names it
const headerless: FyrqoConfig = { api: { version: { default: '1' } } }

export { headerless, loose, untyped }
