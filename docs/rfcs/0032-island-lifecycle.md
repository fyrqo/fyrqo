# RFC 0032: Island loading events

- Start date: 2026-12-19
- Status: implemented (2026-12-19; accepted by the maintainer)
- Tracking: `island-lifecycle` in [the feature tracker](tracker.json)

## Summary

A parent can observe an island while the component's JavaScript is still unavailable. Set
`app.islands.lifecycle: true` to expose a snapshot on `<fyrqo-island>` and a bubbling event. The
default is off. No strategy, import or replay policy changes when a page observes an island.

## Motivation

An island can use a mount hook once its module has loaded. An outer form or panel needs to know
when loading starts, whether the component mounted, and when to restore controls after a failure.
A timer or an observed network request cannot answer those questions.

## Detailed design

The browser writes `data-fyrqo-state` on the host before dispatching `fyrqo:island-state`.
The event is a non-cancelable, bubbling `CustomEvent`. Its detail is `{ state: IslandState }`.
The type `IslandState` is exported from `fyrqo`. The state is local to the event target. Ancestors
observing nested islands should filter by target. There is no global registry or event history.

| State | Trigger |
| --- | --- |
| `waiting` | A new island connection can receive work. This includes an immediate load. |
| `loading` | The first trigger has claimed the pending import, including any locale. |
| `ready` | Hydration or client-only rendering succeeded and the cleanup callback is stored. Queued actions replay after this transition. |
| `error` | Module load, locale load, props parsing or mount failed for this connection. Native controls are released. |

- Publish the pending operation before telling listeners. A synchronous event handler can itself
  trigger intent. Concurrent triggers share the operation.
- Keep the existing `fyrqo:island-error` with its original detail. The new event exposes only
  state. Never serialize props, URLs, exceptions or server context into it.
- A move within one turn keeps the current connection. On a real disconnect release resources
  and clear the snapshot. Ignore stale timers, module completions and queued actions. Reconnecting
  starts a new lifecycle. There is no automatic retry loop or additional network request.
- Late observers read the host attribute. A visitor without JavaScript sees the original server
  content. Avoid hiding useful controls behind a loader. The server sends the same generated
  loader on both runtimes, including streaming responses. Static pages without islands keep their
  existing behavior.

## Cost and alternatives

Use the build's existing island configuration to eliminate state reporting from the default
loader. Measure the two variants separately with a size budget. A persistent observable store
would have to track ownership and lifetime across navigations. Individual events for each state
would require multiple listeners and still need a snapshot for late readers.

## Adoption and validation

The option is additive. Keep existing mount hooks, native form fallbacks and error handlers.
Exercise visible, idle, interaction, load and client-only islands, failed imports, errors in
component code, reentrant intent, moves, disconnects, soft navigation and native replay. Check
the event type in a consumer project and compare production loader sizes.

## Unresolved questions

None for the opt-in event. Explicit retry controls would require their own contract.
