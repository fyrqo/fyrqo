export {}

declare module 'fyrqo/router' {
  interface Platform {
    env: { WEBHOOK_SECRET: string }
  }
}
