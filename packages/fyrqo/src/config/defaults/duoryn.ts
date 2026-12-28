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
/**
 * Milliseconds that a call of a function inside a compiled server may take on the thread of its request. One that takes
 * longer is stopped, and begins again on a thread for such.
 */
export const DUORYN_MOMENT = 1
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

/**
 * `duoryn.workers`: processes of a server in Duoryn that compute at once, so many for each processor of the machine that it
 * runs on, up to `DUORYN_MOST_WORKERS`. Another one stands in for a calculation that takes long, but not at once: with
 * fewer than these, short requests wait beside many long ones. With each one more, the slowest answers under full load
 * take longer, as all of them share the processors.
 */
export const DUORYN_WORKERS_EACH = 8
/** At least so many, also in a container with a part of a processor. */
export const DUORYN_WORKERS_LEAST = 8
/** How the server that starts the program tells it their number, where the config has none. */
export const DUORYN_WORKERS_ENV = 'FYRQO_FRONT_WORKERS'
/** Requests that may wait at once for the server behind one in Duoryn, each in a process beside the workers. */
export const DUORYN_WAITING = 2048
/** The oldest Duoryn that makes a server: with these few workers, long calculations stop one of an older release. */
export const DUORYN_SERVER_LEAST = '0.16.0'
/** The most that Duoryn starts. */
export const DUORYN_MOST_WORKERS = 512
/** The server's program in `dist/server`. */
export const DUORYN_PROGRAM = 'app'
/** The same in front of a Rust server, which has the other name, and with this ending the table of the app's files. */
export const DUORYN_FRONT = 'fyrqo-front'
/**
 * One place for so many of `DUORYN_WAITING` comes on top, for requests that wait or compute for long in the program. As many
 * within it are not for WebSockets and event streams, which stay open: other requests still find a place.
 */
export const DUORYN_KEPT = 8
/** Seconds a request may take at most, which is the longest that Duoryn knows: also a stream ends then. */
export const DUORYN_SERVER_SECONDS = 86_400
/** Milliseconds more than the JavaScript has for its answer: its own error comes first. */
export const DUORYN_PATIENCE = 5000
/** The largest request body that Duoryn takes. */
export const DUORYN_BODY_LIMIT = 256 * 1024 * 1024
/** Bytes of a request body that is read in no time: an endpoint that only computes a little gets no timer for it. */
export const DUORYN_SHORT_BODY = 16_384
/** The folder with the sockets of the JavaScript beside a server in Duoryn, and how many there are. */
export const DUORYN_BEHIND = 'FYRQO_BEHIND'
export const DUORYN_BEHIND_COUNT = 'FYRQO_BEHIND_COUNT'
/** Set: the JavaScript answers all routes, as the server was started with a list of those to serve. */
export const DUORYN_ALL_BEHIND = 'FYRQO_BEHIND_ALL'
/** The folder with the app's files, which the program sends itself, and the name of the table that says which. */
export const DUORYN_FILES = 'FYRQO_FILES'
export const DUORYN_FILE_TABLE = 'files'
/** Which of the sockets a process with the JavaScript listens on. */
export const DUORYN_SOCKET_ENV = 'FYRQO_BEHIND_SOCKET'
/** The header with the address of who asks, from the server in front. No visitor can send it: it is not passed on. */
export const PEER_HEADER = 'x-fyrqo-peer'
/** What a server in Duoryn writes once it listens, before its port. */
export const DUORYN_LISTENS = 'fyrqo listens on '
/** The priority of the program while `server.reserve` is on, as `nice` counts it: 0 is the usual one, 19 the last. */
export const DUORYN_PRIORITY = 5
