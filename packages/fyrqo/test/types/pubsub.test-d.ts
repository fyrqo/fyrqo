// Type tests of the pub/sub adapter (RFC 0016, RFC 0023, RFC 0020): `PubSub` and `memoryPubSub` of `fyrqo/server`,
// `drivers.pubsub`, `sync` on a store, and `pubsubConformance` of `fyrqo/test/drivers`. Type-checked, never run.
import { expectTypeOf } from 'bun:test'
import { type DriverSource, type Drivers, memoryPubSub, type PubSub } from 'fyrqo/server'
import { defineStore, type StoreOptions } from 'fyrqo/store'
import {
  type ConformanceCheck,
  type PubSubConformanceOptions,
  pubsubConformance,
} from 'fyrqo/test/drivers'

// The interface an app's adapter implements: text messages by topic, and an unsubscribe.
declare const ps: PubSub
expectTypeOf(ps.publish).toEqualTypeOf<(topic: string, message: string) => Promise<void>>()
expectTypeOf(ps.subscribe).toEqualTypeOf<
  (topic: string, handler: (message: string) => void) => () => void
>()
expectTypeOf<PubSub['close']>().toEqualTypeOf<(() => Promise<void>) | undefined>()
// @ts-expect-error messages are text
ps.publish('t', new Uint8Array(1))
expectTypeOf(memoryPubSub).toEqualTypeOf<() => PubSub>()

// Given once, in src/hooks.ts: an adapter, or a function of the environment that makes one.
expectTypeOf<Drivers['pubsub']>().toEqualTypeOf<DriverSource<PubSub> | undefined>()
export const drivers: Drivers = { pubsub: ({ env }) => (env.BROKER ? memoryPubSub() : ps) }
// @ts-expect-error a pub/sub adapter has publish and subscribe
export const wrong: Drivers = { pubsub: { publish: async () => {} } }

// A store opts in with `sync`.
expectTypeOf<StoreOptions<object>['sync']>().toEqualTypeOf<boolean | undefined>()
defineStore('flags', () => ({}), { scope: 'app', sync: true })

// Its conformance checks, for any test runner.
expectTypeOf(pubsubConformance).toEqualTypeOf<
  (make: () => PubSub | Promise<PubSub>, options?: PubSubConformanceOptions) => ConformanceCheck[]
>()
expectTypeOf<PubSubConformanceOptions>().toEqualTypeOf<{ timeout?: number; settle?: number }>()
