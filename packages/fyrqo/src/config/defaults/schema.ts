/**
 * Request validation: the rules both runtimes check values with, written once. Each runs in linear time in a
 * backtracking engine (JavaScript's) as well as in Rust's regex-lite, and spells out JavaScript's `\s`, which regex-lite
 * reads as ASCII whitespace only. Plain literals, not `String.raw`: a tagged template is a call, which a bundler keeps in
 * every bundle that imports this module. Imported directly (`#config/defaults-schema`), not re-exported.
 */

const SPACE =
  '\\t\\n\\v\\f\\r \\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff'
/** `format: 'email'`: one `@`, and a dot in the domain that is neither its first nor its last character. */
export const SCHEMA_FORMAT_EMAIL = `^[^${SPACE}@]+@[^${SPACE}@][^${SPACE}@.]*\\.[^${SPACE}@]+$`
export const SCHEMA_FORMAT_UUID =
  '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
export const SCHEMA_FORMAT_URI = `^[a-zA-Z][a-zA-Z0-9+.-]*:[^${SPACE}]*$`
/** A day that exists (RFC 3339): as many as its month has, and February 29 in a leap year alone. */
const DAY =
  '(?:\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|02-(?:0[1-9]|1\\d|2[0-8]))|(?:\\d\\d(?:0[48]|[2468][048]|[13579][26])|(?:[02468][048]|[13579][26])00)-02-29)'
export const SCHEMA_FORMAT_DATE = `^${DAY}$`
/** Such a day, a time (a second may be a leap second, `:60`) and its offset. */
export const SCHEMA_FORMAT_DATE_TIME = `^${DAY}T(?:[01]\\d|2[0-3]):[0-5]\\d:(?:[0-5]\\d|60)(?:\\.\\d+)?(?:Z|[+-](?:[01]\\d|2[0-3]):[0-5]\\d)$`
/** A number in a query string or a path param: decimal only. */
export const SCHEMA_NUMERIC = '^-?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?$'
/** Compiled `pattern`s each runtime keeps for reuse; one past it compiles on each use. */
export const SCHEMA_PATTERN_CACHE = 256
/** Bound request validation work and diagnostic responses in both runtimes. */
export const SCHEMA_MAX_ISSUES = 100
/** A longer body is looked at before a schema library gets it, as a library lists all that is wrong: at this many
 * items of each list. Of a list with one wrong item in thirty that finds ten. */
export const SCHEMA_LARGE_BODY = 64 * 1024
export const SCHEMA_SAMPLE = 300
export const SCHEMA_MAX_DEPTH = 64
