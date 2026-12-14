import { CACHE_STORE_DRIVER, KV_DRIVER } from '#config/defaults'
import type { ResolvedConfig } from './config.ts'

/**
 * What the app keeps in one process's memory (RFC 0026), written to `serve.json` as `perProcess`: the TypeScript
 * server says so when it starts more than one worker. `uses` tells whether a route's source names something.
 */
export function perProcessState(
  config: ResolvedConfig,
  uses: (needle: string) => boolean,
  channels: number,
): string[] {
  const app = config.app
  const memoryKv = (app.data?.kv?.driver ?? KV_DRIVER) === 'memory'
  const out: string[] = []
  const store = app.cache?.store
  // `undefined`: the app's own store, shared or not as it says.
  const driver =
    store === undefined ? CACHE_STORE_DRIVER : 'driver' in store ? store.driver : undefined
  if (driver === 'memory' && uses('revalidate')) out.push('cache')
  if (memoryKv && (uses('.kv') || app.session?.store === 'kv')) out.push('kv')
  if (memoryKv && (Object.keys(app.rateLimit ?? {}).length > 0 || uses('rateLimit')))
    out.push('rateLimit')
  if (channels > 0) out.push('channels')
  return out
}

/** Hosts that scale by starting more instances, where `workers`, `reserve` and `queue` don't apply. */
const SERVERLESS = ['cloudflare', 'vercel', 'netlify', 'aws-lambda']

/** The serverless host the build is for (`cloudflare`, `vercel`…), if it is for one. */
export function serverlessHost(config: Pick<ResolvedConfig, 'adapter'>): string | undefined {
  const name = config.adapter?.name ?? ''
  return SERVERLESS.find((h) => name === `fyrqo/adapters/${h}`)
}

/** The note for a serverless adapter with one of the capacity options set; the build goes on. */
export function serverlessNote(config: ResolvedConfig): string | undefined {
  const host = serverlessHost(config)
  if (!host) return undefined
  const set = (['workers', 'reserve', 'queue'] as const).filter(
    (k) => config.server[k] !== undefined,
  )
  if (set.length === 0) return undefined
  return `[fyrqo] server.${set.join(', server.')}: ${host} runs more instances under load by itself, so ${set.length > 1 ? 'these do' : 'this does'} nothing there.`
}
