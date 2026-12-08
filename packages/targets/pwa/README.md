# @fyrqo/target-pwa (planned, phase 3)

Makes any Fyrqo app installable and offline-capable without adding runtime JS to pages that do not need it.

**Plan**
- Generate `manifest.webmanifest` and icons from `brand`/config.
- Emit a small service worker: precache hashed `/_fyrqo/*` assets (they are immutable), use network-first for HTML with an offline fallback route.
- Register the worker from one tiny inline script, after `load`, so Lighthouse performance stays unaffected.
- Lighthouse "installable" checks in CI.
