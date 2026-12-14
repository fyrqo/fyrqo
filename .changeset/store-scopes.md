---
'fyrqo': minor
---

Stores on the server (RFC 0016): one instance per request in hooks, guards, loaders, actions, endpoints and rendering (it was a fresh one outside rendering); `scope: 'session'` (kept in the session, saved when it changed), `'app'` (one per server instance, optionally saved to a `persist.storage` driver) and `'browser'`; `handoff` (`true`, `false` or the fields that may reach the HTML; `app` stores send nothing by default); and `$queue` for async read-modify-write steps one at a time.
