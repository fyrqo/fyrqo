/**
 * The types of services (RFC 0031 §3) and `defineService()`, which `fyrqo/server` exports: type imports only, so a
 * start file or a route that imports `fyrqo/server` bundles none of the CLI (services.ts is the CLI's side).
 */
import type { RouteLists } from '#config/paths'
import type { Plugin } from '#server'
import type { JobsOptions } from '#spec'
import type { FyrqoConfig, I18nConfig, RoutesConfig, Runtime, ServerOptions } from './config.ts'
import type { System } from './languages/systems.ts'

/** What the isolation check does when a service imports another service's runtime code. */
export type Isolation = 'error' | 'warn' | 'off'

/** A named app. Inherits the root options and can run directly from the shared source tree. */
export interface ServiceConfig
  extends Omit<
    FyrqoConfig,
    | 'services'
    | 'forms'
    | 'defaultService'
    | 'isolation'
    | 'dev'
    | 'types'
    | 'outDir'
    | 'workDir'
    | 'port'
    | 'portAttempts'
    | 'routes'
    | 'i18n'
  > {
  /** Use project options by default. Disable all inherited app settings or selected option groups. */
  inherit?:
    | false
    | Partial<
        Record<
          Exclude<
            keyof FyrqoConfig,
            | 'services'
            | 'forms'
            | 'defaultService'
            | 'srcDir'
            | 'outDir'
            | 'workDir'
            | 'dev'
            | 'types'
            | 'isolation'
            | 'port'
            | 'portAttempts'
          >,
          false
        >
      >
  /** Omit inherited plugins by name, before writing generated types and bundles. */
  excludePlugins?: readonly string[]
  /** Optional start file, from the root. Its folder becomes the source directory. */
  entry?: string
  /** Override inherited localization settings or disable localization for this target. */
  i18n?: Partial<I18nConfig> | false
  /**
   * The production server's port. Started alone, `--port` and `PORT` win. Without it: `server.port`, or 3000, and for
   * apps started together the next free one from there.
   */
  port?: number
  /** The production server's interface. `--host` and `HOST` win at deploy time. */
  host?: string
  /** HTTPS, as `server.tls` takes it. */
  tls?: ServerOptions['tls']
  /** `ts` or `rust`. `--runtime` and `FYRQO_RUNTIME` win. */
  runtime?: Runtime
  /** The system it runs on, as `backend.system`. `--system` wins. */
  system?: System
  /** Which of its routes the service serves, as `backend.routes`; `--include` / `--exclude` narrow it at deploy time. */
  routes?: RouteLists
  /** `fyrqo dev` on one port: requests whose `Host` is one of these go to this service, whatever their path. */
  hosts?: string[]
  /**
   * Another app of `services` whose address this one shares. Both are static, and this one has its pages in a folder of
   * its own (`/admin`): `fyrqo build` puts its files, header rules and 404 page into the build of the other.
   */
  into?: string
  /** This service's isolation check, over the config's `isolation`. */
  isolation?: Isolation
  /**
   * The forms the app is built in, by name: a site, a desktop app, an extension. Each has the app's options with its
   * own over them, and is built, started and deployed as `<app>-<form>`.
   */
  forms?: Record<string, FormConfig>
}

/** One form of an app: any option of a named app but the source, which all its forms share. */
export type FormConfig = Omit<ServiceConfig, 'forms' | 'entry' | 'srcDir' | 'into'>

/** The config keys a start file can't set: they are the repository's, or the config entry's. */
export type AppOnly =
  | 'services'
  | 'forms'
  | 'defaultService'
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
