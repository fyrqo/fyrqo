export {}

declare module 'fyrqo/router' {
  interface Platform {
    env: { CMS_URL: string; CMS_TOKEN: string }
  }
}
