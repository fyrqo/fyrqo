/**
 * Defaults for services (RFC 0031 §3): several APIs in one repository, each from its own start file. Imported
 * directly (`#config/defaults-services`), not re-exported.
 */

/** A service's runtime import of another service's code: `'warn'` (`'error'` fails the build, `'off'` never checks). */
export const SERVICE_ISOLATION = 'warn' as const
/** Each service's work folder, inside `workDir`: `.fyrqo/services/<name>/` (its generated files, types and caches). */
export const SERVICES_WORK_DIR = 'services'
/** In its work folder: the project that the services which call it refer to, and the declarations that project has. */
export const CLIENT_TSCONFIG = 'tsconfig.client.json'
export const DECLARATIONS_DIR = 'declarations'
/** `fyrqo dev`: every service on the dev port, under `/<name>` (`false`), or each on a port of its own (`true`). */
export const DEV_SERVICE_PORTS = false

/** The compiled targets that `fyrqo dev` checks the app for. */
export const DEV_TARGETS = ['duoryn', 'rust'] as const

/** How long `fyrqo dev` waits after a build before it checks them (ms): the next edit ends the wait. */
export const DEV_TARGETS_DELAY = 500

/** How often `fyrqo dev` looks whether the compiled server listens, in milliseconds. */
export const DEV_SOCKET_LOOK = 10
/** What a built service says about itself, in its output folder: what `fyrqo start` and `start()` read. */
export const SERVICE_FILE = 'service.json'
/** The OpenAPI document a service's build keeps in its work folder: the other services' reference pages read it. */
export const SERVICE_DOCUMENT_FILE = 'openapi.json'
/** The header the shared dev port sets on a request it sends to a service under `/<name>`: the prefix it took off. */
export const FORWARDED_PREFIX_HEADER = 'x-forwarded-prefix'
/**
 * Set by `fyrqo start` on the process it runs each service in: the service then stops when its parent's pipe
 * closes, so no service outlives the command, even one killed with SIGKILL.
 */
export const START_PARENT_ENV = 'FYRQO_START_PARENT'

/** Concurrent service builds explicitly requested with --parallel, bounded by the selected count. */
export const SERVICE_PARALLEL = 2

/** Consecutive successful checks before a new service slot can take traffic. */
export const DEPLOY_SUCCESSES = 3
/** Milliseconds allowed for the candidate's readiness checks. */
export const DEPLOY_READINESS = 30000
/** Release artifacts kept for each service including rollback and the active release. */
export const DEPLOY_RETAIN = 3
/** A service must opt in to application-level state transfer. */
export const DEPLOY_STATE = 'shared' as const
/** A deployment without a confidential workload requirement. */
export const DEPLOY_ISOLATION = 'standard' as const

/** Private bind and backend address when a proxy endpoint is given as a port. */
export const PROXY_HOST = '127.0.0.1'
/** Milliseconds a client of the built-in proxy may be silent before the system asks whether it is still there. */
export const PROXY_KEEP_ALIVE = 60_000
