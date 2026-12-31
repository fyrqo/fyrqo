/**
 * The storage interfaces (RFC 0023): what `ctx.kv`, `ctx.db` and `ctx.files` are, and what a driver implements.
 * The same on the Rust runtime (`fyrqo::data`). A driver proves it behaves as the built-in ones do with the
 * checks of `fyrqo/test/drivers`.
 */

/** JSON values, with an optional time to live in seconds. */
export interface KvStore {
  /** The value stored at `key` (a copy), or `null` when there is none or it expired. */
  get<T = unknown>(key: string): Promise<T | null>
  /** Atomically adds one to a counter, starting at zero if absent. Enables limits across workers. */
  increment?(key: string, options: { ttl: number }): Promise<number>
  /** Stores `value` as JSON; it expires after `ttl` seconds when given. A value that isn't JSON rejects. */
  set(key: string, value: unknown, options?: { ttl?: number }): Promise<void>
  /** Removes `key`; a key that isn't there is no error. */
  delete(key: string): Promise<void>
}

/** What `run` reports. */
export interface RunResult {
  /** Rows the statement inserted, changed or deleted. */
  changes: number
  /** The row id of the last insert (SQLite and D1); drivers without one give 0. */
  lastInsertRowid: number
}

/** What each statement of a `batch` reports: `rows` are those of a `SELECT` or a `RETURNING`, else none. */
export interface BatchResult<Row = Record<string, unknown>> extends RunResult {
  rows: Row[]
}

/** The results of a `batch`, one for each statement: `BatchResults<[User, Post]>` for two with rows of their own. */
export type BatchResults<Rows extends readonly unknown[] = Record<string, unknown>[]> = {
  -readonly [I in keyof Rows]: BatchResult<Rows[I]>
}

/** One statement of a `batch`: SQL with `?` placeholders, and its values. */
export interface SqlStatement {
  sql: string
  params?: readonly unknown[]
}

/**
 * SQL with `?` placeholders; rows come back as objects, columns in the order of the query. `transaction`, `batch`
 * and `dialect` are optional: check before use (`if (ctx.db.transaction)`), as a query builder on top does.
 */
export interface Database {
  /** The rows of a query. */
  query<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<T[]>
  /** Runs a statement: how many rows it changed, and the last inserted row id. */
  run(sql: string, params?: readonly unknown[]): Promise<RunResult>
  /** The SQL it speaks (`sqlite`, `postgres`, `mysql`…), so a query builder or an ORM on top can adapt. */
  readonly dialect?: string
  /**
   * Runs `fn` in a transaction: committed when it resolves, rolled back when it throws (and the error goes on).
   * Statements inside go through `tx`, not `ctx.db`: on the built-in SQLite driver, `ctx.db` waits until the
   * transaction ends. Not on D1, which has `batch`.
   */
  transaction?<T>(fn: (tx: Database) => Promise<T>): Promise<T>
  /**
   * Runs statements in order, atomically: all of them, or none when one fails. Each says what it changed and gives its
   * rows, so several lists are one trip: `const [users, posts] = await db.batch<[User, Post]>([…])`.
   */
  batch?<Rows extends readonly unknown[] = Record<string, unknown>[]>(
    statements: readonly SqlStatement[],
  ): Promise<BatchResults<Rows>>
}

/** A stored file: its bytes as a stream, and what is known about it. */
export interface StoredFile {
  body: ReadableStream<Uint8Array>
  size: number
  /** The content type it was stored with. */
  type?: string
  /** Changes whenever the file does (for `ETag`). */
  etag: string
  /** The body as text (once: it reads `body`). Portable to the Rust runtime. */
  text(): Promise<string>
  /** The body parsed as JSON (once). Portable to the Rust runtime. */
  json<T = unknown>(): Promise<T>
}

/** Files by key (`avatars/ann.png`): R2 on Workers, a folder on servers. */
export interface FileStore {
  /** The file at `key`, or `null`. */
  get(key: string): Promise<StoredFile | null>
  /** Stores `body` at `key`, with its content type when given (a `put` without one forgets the old one). */
  put(
    key: string,
    body: ReadableStream<Uint8Array> | ArrayBuffer | Uint8Array | string,
    options?: { type?: string },
  ): Promise<void>
  /** Removes `key`; a key that isn't there is no error. */
  delete(key: string): Promise<void>
  /** Keys starting with `prefix`, sorted. */
  list(prefix?: string): Promise<string[]>
}
