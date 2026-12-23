import { INIT_RETRY_MAX } from '#config/defaults'
import { type ServerInternals, serverWith } from './server.ts'
import { onSignals, type Running, shutdownTimeout, startOrClose } from './shutdown.ts'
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
  const server = serverWith(app, options, internals)
  // `onStart` (RFC 0031 §5) before anything runs; `onStop` once the jobs have stopped.
  await startOrClose(server, () => {})
  // While an `init` that failed waits for its next try, there are no jobs yet, and nothing else that keeps the process.
  const alive = app.jobs && setInterval(() => {}, INIT_RETRY_MAX)
  let removeSignals = (): void => {}
  const stop = async (): Promise<void> => {
    clearInterval(alive)
    removeSignals()
    server.drain()
    await server.idle()
    await server.stop(shutdownTimeout(options))
  }
  let stopped: Promise<void> | undefined
  const running: Running = {
    url: new URL('http://localhost/'),
    port: 0,
    // Asked again, it is the same stop.
    stop: () => (stopped ??= stop()),
  }
  removeSignals = onSignals(options, running.stop)
  return running
}
