export {}

declare module 'fyrqo/router' {
  /** The environment variables that the app reads. */
  interface Platform {
    env: { UPSTREAM_URL?: string }
  }
}
