/**
 * Defaults of the JavaScript that runs in Bun beside a Rust server (RFC 0046 §4). Imported directly
 * (`#config/defaults-beside`), not re-exported.
 */

/** The variable that names the Bun binary to run; `bun` of the `PATH` without it. */
export const ENV_BUN = 'FYRQO_BUN'
/** The variable the server tells Bun its socket in. */
export const BESIDE_SOCKET_ENV = 'FYRQO_BESIDE_SOCKET'
/**
 * The variable the server tells Bun in how many processes of a program with functions of another language there can be:
 * `14/2` is 14 in the whole server, which two share equally.
 */
export const BESIDE_SHARE_ENV = 'FYRQO_BESIDE_SHARE'
/** Milliseconds Bun has to load the app's JavaScript and connect. A server whose Bun takes longer does not start. */
export const BESIDE_START_TIMEOUT = 30_000
/**
 * Milliseconds a program beside the server has from the end of its socket or process until its last words are there. One
 * that it has started can hold its output open for longer.
 */
export const BESIDE_LAST_WORDS = 1000
/** Bytes the arguments of one call take at most, and its result. */
export const BESIDE_FRAME_BYTES = 32 * 1024 * 1024
/** Names of errors from JavaScript that a Rust server keeps. An error with one more is an `Error`. */
export const BESIDE_ERROR_NAMES = 1000
/** Bytes of a response's body that a route in JavaScript sends before the visitor has read some of them. */
export const BESIDE_WINDOW = 256 * 1024

/** What a Rust build does with code it can't compile: `beside` keeps it JavaScript, `refuse` stops the build. */
export const BACKEND_JAVASCRIPT = 'beside' as const
/**
 * How many processes of Bun run that JavaScript beside the Rust server: `auto` is one, and more while these are busy, up
 * to the processors that the server uses.
 */
export const BACKEND_PROCESSES = 'auto' as const
/** Milliseconds between two looks at how much of its time the JavaScript beside a Rust server has computed. */
export const BESIDE_BUSY_EVERY = 250
/** The part of that time from which it is busy, so that one more process is of use. */
export const BESIDE_BUSY_SHARE = 0.7
/** Where the Dockerfile of `rustAdapter()` takes Bun from, for an app with code that stays JavaScript beside its Rust server. */
export const BUN_DOCKER_IMAGE = 'oven/bun:1'
