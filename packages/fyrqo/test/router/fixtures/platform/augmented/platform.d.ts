// What `fyrqo sync` generates for an adapter, reduced to one binding.
export {}

declare module '@fyrqo/router' {
  interface Platform {
    env: { KV: { get(key: string): Promise<string | null> } }
    ctx: { waitUntil(promise: Promise<unknown>): void }
  }
}
