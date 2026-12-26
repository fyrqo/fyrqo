/** Defaults of the functions in `.duo` files (RFC 0046). */

/** Where the Duoryn compiler is, when `duoryn.compiler` does not say it. */
export const ENV_DUORYN = 'FYRQO_DUORYN'
/** Milliseconds one call of a Duoryn program may take. */
export const DUORYN_TIME_LIMIT = 30_000
/** The longest limit a Duoryn program can set for itself: a day. It ends one that nobody waits for any more. */
export const DUORYN_LONGEST = 86_400_000
/** Milliseconds a Duoryn program has to start and connect. */
export const DUORYN_START_TIMEOUT = 10_000
/** Milliseconds without work after which the Duoryn programs that ran beside the first one end. */
export const DUORYN_IDLE = 30_000
/** Calls that wait for a free Duoryn program at most, in one process of the server. */
export const DUORYN_QUEUE = 1000
