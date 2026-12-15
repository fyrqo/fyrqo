import { createServer, type ServerInternals } from './server.ts'
import { onSignals, type Running, shutdownTimeout } from './shutdown.ts'
import type { AppLike, ServeOptions } from './types.ts'

/**
 * `--jobs only` (or `FYRQO_JOBS=only`): the built server as a worker with no HTTP. It runs `init`, then the jobs and
 * the schedules, until a signal stops it gracefully. One process: jobs scale by running more of these.
 */
export async function serveJobsOnly(
  app: AppLike,
  options: ServeOptions,
  internals: ServerInternals = {},
): Promise<Running> {
  if (!app.jobs)
    console.warn('[fyrqo] --jobs only: this app has no jobs (src/jobs), so there is nothing to run')
  const server = createServer(app, options, internals)
  // `onStart` (RFC 0031 §5) before anything runs; `onStop` once the jobs have stopped.
  await server.start()
  let removeSignals = (): void => {}
  const running: Running = {
    url: new URL('http://localhost/'),
    port: 0,
    async stop() {
      removeSignals()
      server.drain()
      await server.idle()
      await server.stop(shutdownTimeout(options))
    },
  }
  removeSignals = onSignals(options, running.stop)
  return running
}
