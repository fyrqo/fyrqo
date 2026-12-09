# ADR 0003: Islands by inference; hydration by client render

- Status: accepted; point 2 superseded by [RFC 0006](../rfcs/0006-island-hydration.md) (islands adopt the server HTML)
- Date: 2026-12-08

## Decision

1. The compiler decides which components are islands. A component is an island if it binds events or refs, creates reactive state, or opts in with `'use island'`. Developers don't sprinkle directives, and static components can never accidentally ship JS.
2. An island "hydrates" by rendering its component on the client with serialized props and replacing the server HTML inside `<fyrqo-island>`, rather than claiming existing DOM nodes.
3. Events that arrive before an island is live are captured and replayed on the element at the same index path.

## Why

- Claiming-hydration requires the server and client output to match exactly. That needs extra markers in HTML and produces mismatch bugs. Islands are small by construction, so re-rendering them is cheap and invisible (`display: contents`, same markup).
- Replaying events gives the "it just works" feel of resumability without serializing closures.

## Trade-offs

- Island props must be JSON-serializable. Functions and children are dropped, with a dev warning (island slots are on the roadmap).
- Focus and selection inside an island are restored only for replayed events.
