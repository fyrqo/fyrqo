---
'fyrqo': minor
---

Store lifecycle (RFC 0016): a baseline with `$revert`, `$commit`, `$dirty`, `$isDirty` and `$changes`; `$reset` by field; `$subscribe` and `select`; undo and redo with `history()` (`$undo`, `$redo`, `$canUndo`, `$canRedo`, `$batch`); an instance per key (`useStore(def, { key })`) and `$dispose`; `schema` (any Standard Schema) checking the server snapshot, saved copies and other tabs; `persist.maxAge`; the unsaved-changes guard (`guard: 'dirty'`); and, in development, `globalThis.__FYRQO_STORES__` for devtools.
