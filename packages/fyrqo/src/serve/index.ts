import type { Running } from './shutdown.ts'
import type { AppLike, ServeOptions } from './types.ts'

export { deployAddress, parseArgs, withDeployArgs } from './args.ts'
export { limitBody } from './body-limit.ts'
export { compressor, negotiate, streamCompress } from './compress.ts'
export { assertEnv, missingEnv, missingEnvMessage } from './env.ts'
export { profileOf } from './features.ts'
export { type Files, nodeFiles } from './files.ts'
export { type Address, addresses, addressText } from './listen.ts'
export {
  type CpuProfiler,
  type Memory,
  type MemoryReading,
  type ProfileHost,
  profileResponse,
} from './profile.ts'
export { clientAddress, type Forwarded, readForwarded } from './proxy.ts'
export { type Connection, createServer, type FyrqoServer, toHandler } from './server.ts'
export type { Running } from './shutdown.ts'
export { fileEtag, noneMatch, parseRange, serveStatic } from './static.ts'
export type * from './types.ts'
export {
  acceptKey,
  isUpgraded,
  nodeWebSocket,
  type ServerSocket,
  SocketShim,
  UPGRADED,
  type UpgradeWebSocket,
  upgradedResponse,
} from './websocket.ts'

/**
 * Runs `app` (a WinterTC `{ fetch }` object or a `(request, platform)` handler) on whatever host
 * this is: Bun, Deno or Node. Flags in `argv` (`--port`, `--host`, `--include`) win over env and options.
 */
export async function serve(
  app: AppLike,
  options: ServeOptions = {},
  argv: readonly string[] = [],
): Promise<Running> {
  const g = globalThis as { Bun?: unknown; Deno?: unknown }
  if (g.Bun) return (await import('./hosts/bun.ts')).serveBun(app, options, argv)
  if (g.Deno) return (await import('./hosts/deno.ts')).serveDeno(app, options, argv)
  return (await import('./hosts/node.ts')).serveNode(app, options, argv)
}
