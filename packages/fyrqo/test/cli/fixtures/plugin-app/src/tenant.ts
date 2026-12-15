import { s } from 'fyrqo/openapi'
import { definePlugin } from 'fyrqo/server'

export const tenant = (options: { header: string }) =>
  definePlugin({
    name: 'tenant',
    rules: s.object({ required: s.boolean() }),
    derive: (ctx) => ({ tenant: ctx.request.headers.get(options.header) ?? 'public' }),
  })

/** Not listed in the config: what its `derive` adds is not on `ctx`. */
export const audit = definePlugin({ name: 'audit', derive: () => ({ auditor: 'x' }) })
