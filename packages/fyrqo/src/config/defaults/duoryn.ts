/** Defaults of the functions in `.duo` files (RFC 0046). */

/** Where the Duoryn compiler is, when `duoryn.compiler` does not say it. */
export const ENV_DUORYN = 'FYRQO_DUORYN'
/** What the errors of Duoryn functions are called. */
export const DUORYN_ERROR = 'DuorynError'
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
/** Calls that one Duoryn program has at most while all are busy: the one it works on, and short ones behind it. */
export const DUORYN_AHEAD = 16
/** Milliseconds that these calls take together at most, by what the last ones of the same functions took. */
export const DUORYN_AHEAD_TIME = 2
/** Bytes of a call that is sent behind another one at most. All of them fit into the buffer of the socket. */
export const DUORYN_AHEAD_BYTES = 8192
/** Milliseconds after which a call that takes that long loses those behind it to other processes. */
export const DUORYN_AHEAD_PATIENCE = 20
/** The number of an empty frame that takes back the calls a Duoryn program has not begun, and of its answer to that. */
export const DUORYN_TAKE_BACK = 0xffff_ffff
/**
 * How much a server keeps at most of what one Duoryn program writes to standard error during a call: bytes on Rust, the
 * length of a string in JavaScript. The older part is shown at once, the newest can say why the program stopped.
 */
export const DUORYN_SAID = 65_536
/** A line that a Duoryn program writes to standard error after a call that may have written something there. */
export const DUORYN_MARK = '\u0001\n'
/** The generated part of a Duoryn program, which calls the functions. */
export const DUORYN_MAIN = 'fyrqo-main'
