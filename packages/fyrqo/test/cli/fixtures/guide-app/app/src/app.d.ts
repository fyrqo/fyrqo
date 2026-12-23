/** What the sign-in keeps, and what a hook puts on `ctx.locals`: the app's one declaration of both. */
export {}

declare module 'fyrqo/router' {
  interface SessionData {
    userId: string
    role: 'admin' | 'member'
  }
  interface Locals {
    user?: { id: string; name: string; role: 'admin' | 'member' }
  }
}
