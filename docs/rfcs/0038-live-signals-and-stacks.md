# RFC 0038: Preserve compatible signals and map development errors

- Start date: 2026-12-22
- Status: implemented (2026-12-22; accepted by the maintainer on 2026-12-22)

## Motivation

An edit to a button's label should retain its counter. Editing the counter's initial value
should show that change. A failure should point the developer at the component that threw.

## Design

Only the live development compiler wraps direct component-local `signal` declarations.
Match a signal by component, binding name and initializer signature, including imported aliases.
Match replaced islands by module path, export, props, strategy, locale and instance order.
Transfer cloneable data to the fresh signal before the replacement component binds its effects.
Keep active and waiting instances in weak maps. Skip ambiguous changes to instance counts.
Preserve the existing morph for unchanged islands. Never retain a disposed effect, DOM handle
or callback as signal state. A full reload resets local state.

Resolve browser frames on demand using Bun's inline source maps. The overlay sends only
same-origin script paths and line/column positions. The dev server looks up an exact generated
script in the two generations it serves. It never follows map URLs or reads referenced
source files. On failed lookup the original frame stays visible. Development JSX transforms
preserve source line positions through helper injection and removal of server declarations.
Production bundles, map policy and island activation are unchanged.

## Verification

Edit a live counter in Chrome, confirm the new handler uses the existing value, then change its
initializer and confirm a reset. Throw a client error and check the overlay reports the component
and source line. Check invalid positions, expired assets, private files and scripts without maps.
Check that production and server transforms omit signal instrumentation.
