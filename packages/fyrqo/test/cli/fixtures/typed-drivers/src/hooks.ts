/** Drivers of the app's own, as a driver package would give them (declared: only their types matter here). */
import type { Database, Drivers, KvStore } from 'fyrqo/server'

/** A database with a method of its own. */
export interface Pg extends Database {
  readonly dialect: 'postgres'
  listen(channel: string): Promise<void>
}
declare function postgres(url: unknown): Pg

export type Redis = KvStore & { ping(): Promise<'PONG'> }
declare const redis: Redis

export const drivers = {
  db: ({ env }) => postgres(env.DATABASE_URL),
  kvs: { cache: redis },
} satisfies Drivers
