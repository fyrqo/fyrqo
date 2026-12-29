/** The keys of sessions (RFC 0018), and whose a session is (RFC 0045 §2). */

/** Characters that each secret in `SESSION_SECRET` has at least. */
export const SESSION_SECRET_LENGTH = 32

/** `regenerate({ owner })`: the `ctx.kv` key of an owner's mark is this and the owner. A new mark ends their sessions. */
export const SESSION_OWNER_PREFIX = 'fyrqo:session-owner:'
/** The longest owner of a session, in bytes of UTF-8: a key of Workers KV has at most 512. */
export const SESSION_OWNER_LENGTH = 256
/** Seconds an owner's mark is kept longer than a session can live: the clocks of two servers can differ. */
export const SESSION_CLOCK_SKEW = 3600
