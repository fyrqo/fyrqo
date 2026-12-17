/**
 * The types of services (RFC 0031 §3) and `defineService()`, which `fyrqo/server` exports: type imports only, so a
 * start file or a route that imports `fyrqo/server` bundles none of the CLI (services.ts is the CLI's side).
 */
import type { RouteLists } from '#config/paths'
import type { Plugin } from '#server'
import type { JobsOptions } from '#spec'
import type { FyrqoConfig, RoutesConfig, Runtime, ServerOptions } from './config.ts'
import type { EnvConfig } from './env.ts'

/** What the isolation check does when a service imports another service's runtime code. */
export type Isolation = 'error' | 'warn' | 'off'

/** One entry of `services` in the config: the start file, and what the deployment decides. */
export interface ServiceConfig {
  /** The start file, from the root (`services/billing/server.ts`): it default-exports `defineService()`. */
  entry: string
  /** The production server's port. `--port` and `PORT` win at deploy time. */
  port?: number
  /** The production server's interface. `--host` and `HOST` win at deploy time. */
  host?: string
  /** HTTPS, as `server.tls` takes it. */
  tls?: ServerOptions['tls']
  /** `ts` or `rust`. `--runtime` and `FYRQO_RUNTIME` win. */
  runtime?: Runtime
  /** Which of its routes the service serves, as `backend.routes`; `--include` / `--exclude` narrow it at deploy time. */
  routes?: RouteLists
  /** The variables it reads and needs, as `env` (RFC 0015): set, it replaces the app's per key. */
  env?: EnvConfig
  /** `fyrqo dev` on one port: requests whose `Host` is one of these go to this service, whatever their path. */
  hosts?: string[]
  /** This service's isolation check, over the config's `isolation`. */
  isolation?: Isolation
}

/** The config keys a start file can't set: they are the repository's, or the config entry's. */
export type AppOnly =
  | 'services'
  | 'isolation'
  | 'dev'
  | 'types'
  | 'srcDir'
  | 'routesDir'
  | 'channelsDir'
  | 'hooksFile'
  | 'outDir'
  | 'workDir'
  | 'port'
  | 'portAttempts'
  | 'routes'
  | 'jobs'

/**
 * A service's start file (`defineService({ … })`): its routes folder, hooks and plugins, and any other option a
 * single app has. Folders and files are relative to the start file. The config's entry decides the port, host, TLS,
 * runtime, route lists and environment.
 */
export interface ServiceOptions extends Omit<FyrqoConfig, AppOnly> {
  /** Its routes folder (`'./routes'`, the default), or that and the typed-routes options as `{ dir, … }`. */
  routes?: string | (RoutesConfig & { dir?: string })
  /** Its hooks module (`'./hooks.ts'`), as `src/hooks.ts` is the app's. Default `./hooks` (`.ts` or `.js`). */
  hooks?: string
  /** Its realtime channels' folder. Default `./channels`. */
  channels?: string
  /** Its background jobs: their folder (`dir`, default `./jobs`) and the queue, as `jobs` in the config. */
  jobs?: JobsOptions & { dir?: string }
}

/** Identity helper that types a service's start file; it keeps each plugin's own types, for `fyrqo sync`. */
export function defineService<const P extends readonly Plugin[] = readonly []>(
  service: ServiceOptions & { plugins?: P },
): ServiceOptions & { plugins?: P } {
  return service
}
