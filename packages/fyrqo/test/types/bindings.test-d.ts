// Type tests of `bindings` (RFC 0051): `ctx.platform.env` with what `fyrqo sync` declares.
import { expectTypeOf } from 'bun:test'
import type { AppPlatform, BindingRegistry, Platform, RequestContext } from 'fyrqo/router'

// None are declared here: the platform is the host's.
expectTypeOf<keyof BindingRegistry>().toBeNever()
expectTypeOf<AppPlatform>().toEqualTypeOf<Platform>()
expectTypeOf<RequestContext['platform']>().toEqualTypeOf<AppPlatform>()
