import { s } from 'fyrqo/openapi'
import { definePlugin, json } from 'fyrqo/server'

/** The tenant plugin's options: the request header that names the tenant. */
export interface TenantOptions {
  header: string
}

/**
 * A small plugin in both languages (RFC 0031): `ctx.tenant` from a header, a `tenant` key in `rules` that can require
 * one, and an `x-tenant` header on the answer. Its Rust half is `tenant` in `server/src/lib.rs`.
 *
 * Anybody can send the header. An app lets the proxy in front of it set it, or takes the tenant from the session.
 */
export const tenant = (options: TenantOptions) =>
  definePlugin({
    name: 'tenant',
    rules: s.object({ required: s.boolean() }),
    derive: (ctx) => ({ tenant: ctx.request.headers.get(options.header) ?? 'public' }),
    before: (ctx, rule) => {
      if (rule?.required && ctx.tenant === 'public')
        return json({ message: `${options.header} is required` }, { status: 400 })
    },
    after: ({ ctx, response }) => {
      response.headers.set('x-tenant', ctx.tenant)
    },
    rust: { plugin: 'rust_app_server::tenant', options },
  })
