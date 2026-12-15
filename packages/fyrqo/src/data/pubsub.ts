/**
 * Messages between the server instances of an app (RFC 0016, RFC 0023): what `drivers.pubsub` in `src/hooks.ts`
 * implements, so `app` stores with `sync: true` and realtime rooms reach every instance. Fyrqo ships the interface
 * and `memoryPubSub()` (one process, and tests); the broker (Redis, Valkey, NATS, Postgres `NOTIFY`…) and its client
 * are the app's. The Rust runtime has the same trait (`fyrqo::pubsub::PubSub`) and the same messages.
 *
 * Messages are strings: what Fyrqo sends is JSON text, every broker carries text as it is (Postgres `NOTIFY` carries
 * nothing else), and bytes would only be decoded back to the same text at each end.
 */

/** A topic-based broker: each message published to a topic reaches every subscriber of it, on every instance. */
export interface PubSub {
  /** Sends `message` to every subscriber of `topic`, this instance's own included. */
  publish(topic: string, message: string): Promise<void>
  /**
   * Calls `handler` with each message published to `topic` from now on, in the order each publisher sent them.
   * Returns the unsubscribe; after it, `handler` is not called again.
   */
  subscribe(topic: string, handler: (message: string) => void): () => void
  /** Ends its connections. Fyrqo doesn't call it: it is for the app's own shutdown code and tests. */
  close?(): Promise<void>
}

/**
 * A `PubSub` within one process: every subscriber of this object gets every message, in a later microtask (as from a
 * broker, never during `publish`). For one instance, and for tests that run several in one process.
 */
export function memoryPubSub(): PubSub {
  const topics = new Map<string, Set<(message: string) => void>>()
  return {
    async publish(topic, message) {
      // The subscribers when it was sent: one that subscribes meanwhile doesn't get it.
      const handlers = [...(topics.get(topic) ?? [])]
      if (handlers.length === 0) return
      queueMicrotask(() => {
        // Not to one that unsubscribed meanwhile: after its unsubscribe, a handler hears nothing.
        for (const handler of handlers) {
          if (!topics.get(topic)?.has(handler)) continue
          // One failing subscriber doesn't keep the message from the others.
          try {
            handler(message)
          } catch (e) {
            console.error('[fyrqo] a pub/sub subscriber failed:', e)
          }
        }
      })
    },
    subscribe(topic, handler) {
      // A function of its own, so the same handler subscribed twice is two subscriptions.
      const own = (message: string): void => handler(message)
      let set = topics.get(topic)
      if (!set) {
        set = new Set()
        topics.set(topic, set)
      }
      set.add(own)
      return () => {
        const now = topics.get(topic)
        now?.delete(own)
        if (now?.size === 0) topics.delete(topic)
      }
    },
    async close() {
      topics.clear()
    },
  }
}
