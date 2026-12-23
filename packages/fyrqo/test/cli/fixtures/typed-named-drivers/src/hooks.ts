/** `drivers` with the type `Drivers` in place of `satisfies Drivers`: which stores it has is not in the type. */
import type { Drivers, KvStore } from 'fyrqo/server'

declare const redis: KvStore

export const drivers: Drivers = { kvs: { sessions: redis } }
