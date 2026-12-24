import type { Before } from 'fyrqo/server'

/** `ctx.path` is one path for a page in every language: `/about` for `/es/about`. */
const tellPath: Before = (ctx) => {
  ctx.setHeader('x-path', ctx.path)
}

export const before = [tellPath]
