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
 * `duoryn.workers`: processes of a server in Duoryn that compute at once. Without it one for each processor of the machine
 * that it runs on, up to `DUORYN_MOST_WORKERS`, and at least so many, also in a container with a part of a processor. More of
 * them only take the processors from each other: with eight for each, a machine with 16 threads gave less than half as many
 * small answers. Fewer could all be held by the calculations that the gate lets run.
 */
export const DUORYN_WORKERS_LEAST = 8
/** How the server that starts the program tells it their number, where the config has none. */
export const DUORYN_WORKERS_ENV = 'FYRQO_FRONT_WORKERS'
/**
 * `duoryn.waiting`: requests that may wait at once for the server behind one in Duoryn. Without it as many as fit into
 * one part of `DUORYN_WAITING_PART` of the memory that the server may use, at least `DUORYN_WAITING_LEAST`.
 */
export const DUORYN_WAITING_PART = 4
/** Bytes that one of them takes when it waits in a process beside the workers: a large upload, or one for a Rust server. */
export const DUORYN_WAITING_BYTES = 135_000
export const DUORYN_WAITING_LEAST = 256
/** Each may be a process. Without the option they take no more than one part of so many of those that the system allows. */
export const DUORYN_WAITING_PROCESSES = 2
/** The most: Duoryn lets a million wait, and some are for `DUORYN_KEPT` and for two times `DUORYN_MOST_WORKERS`. */
export const DUORYN_WAITING_MOST = 772_000
/** How the server that starts the program tells it their number, where the config has none. */
export const DUORYN_WAITING_ENV = 'FYRQO_FRONT_WAITING'
/** The oldest Duoryn that makes a server: 0.19 loses the second request of a connection whose first answer another process gives. */
export const DUORYN_SERVER_LEAST = '0.20.0'
/** The oldest Duoryn that makes programs for Linux on ARM64. */
export const DUORYN_ARM64_LEAST = '0.21.0'
/** The most that Duoryn starts. */
export const DUORYN_MOST_WORKERS = 65_536
/** The server's program in `dist/server`. */
export const DUORYN_PROGRAM = 'app'
/** The same in front of a Rust server, which has the other name, and with this ending the table of the app's files. */
export const DUORYN_FRONT = 'fyrqo-front'
/**
 * One place for so many of `duoryn.waiting` comes on top, for requests that wait or compute for long in the program. As many
 * within it are not for event streams, which stay open: other requests still find a place.
 */
export const DUORYN_KEPT = 8
/** Seconds a request may take at most, which is the longest that Duoryn knows: also a stream ends then. */
export const DUORYN_SERVER_SECONDS = 86_400
/** Milliseconds more than the JavaScript has for its answer: its own error comes first. */
export const DUORYN_PATIENCE = 5000
/** The largest request body that Duoryn takes. */
export const DUORYN_BODY_LIMIT = 1024 * 1024 * 1024
/** Bytes of a request body that is read in no time: an endpoint that only computes a little gets no timer for it. */
export const DUORYN_SHORT_BODY = 16_384
/** Bytes of an answer that the program holds in memory at most. It passes on a longer one while it comes. */
export const DUORYN_WHOLE = 4_194_304
/** Bytes that it sends and reads at once, and of the first read, before the length of an answer is known. */
export const DUORYN_PIECE = 65_536
export const DUORYN_HEAD = 4096
/** Connections to the server behind it that it keeps open. */
export const DUORYN_CONNECTIONS = 65_536
/** How often it tries to connect to that server while it starts, and the milliseconds between two times. */
export const DUORYN_TRIES = 40
export const DUORYN_PAUSE = 50
/** Milliseconds after which it looks whether the visitor is still there. */
export const DUORYN_LOOK = 1000
/** Lists and objects inside each other, up to which it reads a JSON body. The JavaScript answers a deeper one. */
export const DUORYN_DEEPEST = 512
/** The folder with the sockets of the JavaScript beside a server in Duoryn, and how many there are. */
export const DUORYN_BEHIND = 'FYRQO_BEHIND'
export const DUORYN_BEHIND_COUNT = 'FYRQO_BEHIND_COUNT'
/** Set: the JavaScript answers all routes, as the server was started with a list of those to serve. */
export const DUORYN_ALL_BEHIND = 'FYRQO_BEHIND_ALL'
/** The folder with the app's files, which the program sends itself, and the name of the table that says which. */
export const DUORYN_FILES = 'FYRQO_FILES'
export const DUORYN_FILE_TABLE = 'files'
/** The file beside the sockets that says that `init` of the app has run. Until then its JavaScript answers all requests. */
export const DUORYN_BEGUN = 'begun'
/** The file beside the sockets in which the app's JavaScript says what constants are. */
export const DUORYN_GIVEN = 'given'
/** The folder beside the sockets with the compressed copies of files, which the process that made them puts there. */
export const DUORYN_COPIES = 'copies'
/** The folder beside the sockets with the fresh copies of routes with `revalidate`, and the file with the routes that have some. */
export const DUORYN_SHELF = 'shelf'
export const DUORYN_SHELVED = 'shelved'
/** The longest address of a copy there, in bytes: it is the name of its file. */
export const DUORYN_SHELF_KEY = 200
/** Files of up to so many bytes are in the memory of the program, as many as fit into one part of so many of the memory. */
export const DUORYN_FILE_KEPT = 65_536
export const DUORYN_FILES_PART = 64
/** How the server that starts the program tells it how many bytes that are. */
export const DUORYN_FILES_KEPT_ENV = 'FYRQO_FILES_KEPT'
/** Milliseconds that a file has been the same for before it is kept: some disks count their time in seconds. */
export const DUORYN_FILE_SETTLED = 3000
/** Which of the sockets a process with the JavaScript listens on. */
export const DUORYN_SOCKET_ENV = 'FYRQO_BEHIND_SOCKET'
/** The header with the address of who asks, from the server in front. No visitor can send it: it is not passed on. */
export const PEER_HEADER = 'x-fyrqo-peer'
/** The socket of the program itself in the folder of the sockets, when it has no public address. */
export const DUORYN_OWN_SOCKET = 'front'
/** What a server in Duoryn writes once it listens, before its port. */
export const DUORYN_LISTENS = 'fyrqo listens on '
/**
 * What the server that starts the program says of `server.reserve`, `queueTime`, `queue` (0: as many as may wait) and
 * `retryAfter`, in this order, then the paths that are always answered. Empty without a reserve.
 */
export const DUORYN_GATE = 'FYRQO_FRONT_GATE'
/** The milliseconds between two looks of the program at the machine (`server.reserveInterval`). */
export const DUORYN_GATE_INTERVAL = 'FYRQO_FRONT_GATE_INTERVAL'
/**
 * The numbers of a program that its processes share for the gate: where they begin, and how many. A program has 8,388,608,
 * and the last of them says how many there are.
 */
export const DUORYN_SHARED = 8_387_584
export const DUORYN_SHARES = 512
/** Up to so many microseconds a route of the program is quick: long calculations beside it do not hold it up (`gate.duo`). */
export const DUORYN_QUICK = 1000
/** The longest that a waiting request sleeps before it looks again whether its turn has come (ms): each look is a switch of processes. */
export const DUORYN_NAP = 250
/**
 * The same for rate limits: where their numbers begin, and how many counts have a place, with two numbers each. Only pages
 * of them that are used take memory. A count has a choice of `DUORYN_LIMIT_WAYS` places and stays below `DUORYN_LIMIT_MOST`.
 */
export const DUORYN_LIMITS = 6_290_432
export const DUORYN_LIMIT_PLACES = 1_048_576
export const DUORYN_LIMIT_WAYS = 8
export const DUORYN_LIMIT_MOST = 4_194_304
/** Where the numbers begin in which a process of the program keeps what it knows of its request for the log (`logs.duo`). */
export const DUORYN_NOTES = 6_289_920
/** The same for what the code of a route writes with `console`, and how many numbers there are for it (`lines.duo`). */
export const DUORYN_LINES = 6_150_144
export const DUORYN_LINE_PLACES = 8192
/**
 * The numbers for the requests that the JavaScript has while no process waits for them (`lanes.duo`): where they begin, how
 * many processes with the JavaScript are asked this way, how many requests have a place, with two numbers each.
 */
export const DUORYN_CALLS = 6_018_048
export const DUORYN_LANES = 256
export const DUORYN_CALL_PLACES = 65_536
/** The processes of the program that read the answers. With four processors one gave 66,000 a second, two 68,000 and four 69,000. */
export const DUORYN_LANE_READERS = 2
/** The most bytes of a request or of a part of an answer that go in one piece. A longer request goes over HTTP. */
export const DUORYN_LANE_BYTES = 65_536
/** Bytes that a reader takes at once, and those of a visitor's answer that the JavaScript hears of at once. */
export const DUORYN_LANE_READ = 262_144
export const DUORYN_LANE_TOLD = 65_536
/** Bytes of one answer that may be on their way to its visitor: the JavaScript waits before it makes more. */
export const DUORYN_LANE_WINDOW = 262_144
/** Milliseconds between two tries to reach a process with the JavaScript, and until a reader looks whether the server stops. */
export const DUORYN_LANE_AGAIN = 50
export const DUORYN_LANE_WAIT = 200
/** Milliseconds between two looks for requests whose worker has died. */
export const DUORYN_LANE_SWEEP = 10_000
/** Milliseconds between two questions of the JavaScript whether a visitor still waits. */
export const DUORYN_LANE_ASK = 1000
/** What the first byte of a connection says of it: requests come on it, or answers go back. */
export const DUORYN_LANE_ASKS = 1
export const DUORYN_LANE_ANSWERS = 2
/** What a frame of the JavaScript is: a whole answer, the beginning, a part and the end of one, a broken one, a question. */
export const DUORYN_FRAME_WHOLE = 1
export const DUORYN_FRAME_BEGINS = 2
export const DUORYN_FRAME_PART = 3
export const DUORYN_FRAME_ENDS = 4
export const DUORYN_FRAME_BREAKS = 5
export const DUORYN_FRAME_WAITS = 6
/** What the program says back: how much of an answer its visitor has, or that nobody waits for it. */
export const DUORYN_FRAME_SENT = 1
export const DUORYN_FRAME_LEFT = 2
/** What the name of the socket for such requests has at its end. */
export const DUORYN_LANE_SOCKET = '.calls'
/** How the server that starts the program tells it the time zone of the machine, such as `Europe/Berlin`. */
export const DUORYN_ZONE = 'FYRQO_ZONE'
/** How the server that starts the program tells it `profile.slow`, in nanoseconds. */
export const DUORYN_SLOW = 'FYRQO_FRONT_SLOW'
/** The same for `server.telemetry`: the part of new traces that is recorded, and what begins the line of a span. */
export const DUORYN_TRACES = 'FYRQO_FRONT_TRACES'
/** `telemetry.sample` counts in these parts there. */
export const DUORYN_SAMPLE_PARTS = 1_000_000
/** The numbers that its processes share for `server.metrics` (`counts.duo`), and how many different answers have a place. */
export const DUORYN_COUNTS = 6_158_336
export const DUORYN_COUNT_PLACES = 65_536
/** The most buckets that the program counts for `server.metrics.buckets`. */
export const DUORYN_COUNT_BOUNDS = 500
/** How the server that starts the program tells it what `server.metrics` says (`frontMetrics`). */
export const DUORYN_METRICS = 'FYRQO_FRONT_METRICS'
/** The file with its counts, beside the sockets: this and when it started. */
export const DUORYN_COUNTED = 'counted.'
/** The milliseconds between two writes of that file where a scraper asks the server beside (`server.admin`). */
export const DUORYN_COUNTS_INTERVAL = 1000
/** How the server that starts the program tells it what `server.logs` says: `json` or `text`, then the names to hide. */
export const DUORYN_LOG = 'FYRQO_FRONT_LOG'
/** What the server in front has counted for the rate limits of a request. No visitor can send it, as `PEER_HEADER`. */
export const COUNTED_HEADER = 'x-fyrqo-counted'
/** The body is what the action of the page came to, which the server in front has run. No visitor can send it, as `PEER_HEADER`. */
export const ACTED_HEADER = 'x-fyrqo-acted'
