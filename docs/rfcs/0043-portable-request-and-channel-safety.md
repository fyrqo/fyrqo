# RFC 0043: Portable request validation, channel membership and job recovery

- Start date: 2026-12-22
- Status: implemented (2026-12-22; accepted by the maintainer on 2026-12-22)

## Motivation

A channel URL is a routing hint. Only the application can authorize its recipients.
Applications also need consistent validation, delivery and reporting when moving between
TypeScript and Rust or between a dedicated host and a scheduler.

## Design

1. Join only `conn:<own id>` automatically. Keep the requested room available in `conn.url`.
   A channel checks the authenticated principal before calling `conn.join(room)`.
   Reject joins after close and subscriptions to another connection’s address. Count
   queued data before a socket handoff and close the session on a failed handoff.
   Rust hosts can use `open_with` to enforce transport settings during authorization.
   Hosts exposing `bufferedAmount` count those bytes against `maxQueuedBytes`.
   A TypeScript host selecting its process count automatically keeps SSE channels on
   one worker. Explicit pools must arrange session affinity or choose WebSocket only.
2. Bound validation failures and recursive descent. Preserve nullable, optional, enum
   and default semantics, accept lists in browser forms and reject repeated scalars.
   Check safe integers and finite numbers. Support local schema references and
   compound branch semantics. Reject unsupported constraints at schema resolution.
   Compile only shapes the optimized validator enforces identically.
3. Scope queue keys by job name. Count abandoned claims toward retry limits. A custom
   queue can implement `unlock(key, until)` to release a failed enqueue’s own lock.
   Recover a host scheduler’s latest due minute within the past hour. Generate a
   scheduler for delayed and retried jobs on Vercel and Netlify. Supply an optional
   deployable EventBridge Scheduler template for AWS Lambda.
4. Preserve caller-supplied media preferences, binary responses and stream lifetimes.
   Report unexpected RPC and stream failures through request hooks. Finish a failed
   TypeScript event source with a generic error event after any events already sent.
   Describe search fields, references and operation ids consistently in OpenAPI.
5. Stop catalog extraction before rewriting a conflicted file. Bound optional fuzzy
   suggestion work independently of the exact translation table.

## Migration and verification

Authorize URL-requested subscriptions in `join` and reconnect existing clients. Drain
old keyed jobs before changing persistent key formats. Ensure each shared SQLite store
has an explicit file path. Check host scheduling support and set the Vercel cron secret
when jobs are present. Review unsupported external schemas before release.

Exercise unauthorized room requests, failed handoffs, slow consumers and hibernation.
Compare both validation runtimes using shared forms, SQL and Protobuf fixtures. Test
failed enqueues, missed leases, delayed scheduler calls, DST transitions, staged API
requests, stream errors and large catalog changes.
