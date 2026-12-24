/**
 * The SQL of the `database` driver: the same tables and statements on both runtimes, so a TypeScript server and a
 * Rust one can share a queue (`crates/fyrqo/src/jobs/database.rs` has the same text; a parity test compares them).
 * `?` placeholders, and nothing past what SQLite, D1 and Postgres all take (`ON CONFLICT DO NOTHING`, `RETURNING`,
 * `BIGINT`).
 */
import { JOBS_LOCK_TABLE, JOBS_TABLE } from '#config/defaults-jobs'

const T = JOBS_TABLE
const L = JOBS_LOCK_TABLE

/** Columns read back into a job record. */
const COLUMNS =
  'id, name, payload, attempts, run_at, created_at, job_key, request_id, error, failed_at'

/** The due jobs of a name, oldest first. */
const DUE = `SELECT id FROM ${T} WHERE name = ? AND state = 'queued' AND run_at <= ? AND held_until <= ? ORDER BY run_at LIMIT ?`

export const SQL = {
  createJobs: `CREATE TABLE IF NOT EXISTS ${T} (id TEXT PRIMARY KEY, name TEXT NOT NULL, payload TEXT, state TEXT NOT NULL, attempts BIGINT NOT NULL, run_at BIGINT NOT NULL, held_until BIGINT NOT NULL, job_key TEXT UNIQUE, request_id TEXT, error TEXT, created_at BIGINT NOT NULL, failed_at BIGINT)`,
  createIndex: `CREATE INDEX IF NOT EXISTS ${T}_due ON ${T} (name, state, run_at)`,
  createLocks: `CREATE TABLE IF NOT EXISTS ${L} (lock_key TEXT PRIMARY KEY, held_until BIGINT NOT NULL)`,
  insert: `INSERT INTO ${T} (id, name, payload, state, attempts, run_at, held_until, job_key, request_id, created_at) VALUES (?, ?, ?, 'queued', ?, ?, 0, ?, ?, ?) ON CONFLICT DO NOTHING`,
  byKey: `SELECT id FROM ${T} WHERE job_key = ?`,
  due: DUE,
  // One statement: a job is taken and known, or it still waits. Who comes second finds it held.
  take: `UPDATE ${T} SET held_until = ?, attempts = attempts + 1 WHERE state = 'queued' AND held_until <= ? AND id IN (${DUE}) RETURNING ${COLUMNS}`,
  complete: `DELETE FROM ${T} WHERE id = ?`,
  // Not once a later run holds the job: its worker would lose it, and a third one would take it beside.
  again: `UPDATE ${T} SET run_at = ?, held_until = 0, error = ? WHERE id = ? AND attempts <= ?`,
  dead: `UPDATE ${T} SET state = 'failed', job_key = NULL, held_until = 0, error = ?, failed_at = ? WHERE id = ? AND attempts <= ?`,
  release: `UPDATE ${T} SET held_until = 0, attempts = attempts - 1 WHERE id = ? AND attempts = ?`,
  names: `SELECT name, COUNT(*) AS jobs FROM ${T} WHERE state = 'queued' AND run_at <= ? AND held_until <= ? GROUP BY name`,
  // From the index alone: it reads no job, however many there are.
  counts: `SELECT name, state, COUNT(*) AS jobs FROM ${T} WHERE state = 'failed' OR run_at <= ? GROUP BY name, state`,
  failed: `SELECT ${COLUMNS} FROM ${T} WHERE state = 'failed' ORDER BY failed_at DESC LIMIT ?`,
  retry: `UPDATE ${T} SET state = 'queued', attempts = 0, run_at = ?, held_until = 0, error = NULL, failed_at = NULL WHERE id = ? AND state = 'failed'`,
  unlockTick: `DELETE FROM ${L} WHERE lock_key = ? AND held_until = ?`,
  unlock: `DELETE FROM ${L} WHERE held_until <= ?`,
  lock: `INSERT INTO ${L} (lock_key, held_until) VALUES (?, ?) ON CONFLICT DO NOTHING`,
} as const
