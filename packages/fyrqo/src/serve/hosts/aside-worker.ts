/** A process of `node:cluster` beside the workers of a server (RFC 0052). */
import process from 'node:process'
import type { Deployed } from '../args.ts'
import type { ServerInternals } from '../server.ts'
import { onSignals, type Running } from '../shutdown.ts'
import type { AppLike } from '../types.ts'
import { serveAside } from './aside-server.ts'
import { asideSocket, listening, tellSupervisor } from './cluster.ts'

interface Place {
  opts: Deployed
  path: string
  cores: number
}

/** Where this process answers, when it is one beside the workers. */
export function asAside(opts: Deployed, cores: number): Place | undefined {
  const path = asideSocket()
  return path === undefined ? undefined : { opts, path, cores }
}

/** Serves what the workers hand on, until the supervisor stops it or nobody has asked for a while. */
export async function serveAsideWorker(
  app: AppLike,
  { opts, path, cores }: Place,
  internals: Pick<ServerInternals, 'host' | 'memory' | 'watchBody'>,
): Promise<Running> {
  const { running, server } = await serveAside(
    app,
    opts,
    path,
    { ...internals, cores },
    tellSupervisor,
    () => void running.stop().finally(() => process.exit(0)),
  )
  onSignals(opts, running.stop, { server })
  listening()
  return running
}
