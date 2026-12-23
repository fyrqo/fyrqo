---
"fyrqo": patch
---

Saved state survives Back, other tabs, slow storage and undo.

Changes: a storage driver gets one write at a time, and the next one holds the newest state. If your driver counts or logs each `set`, it sees fewer calls. When the visitor leaves the page, the waiting write starts at once.

Changes: with `history()`, loading a saved copy is no step any more, and a step goes back over the fields it changed only. The first undo after opening a page could empty a document and save the empty one.

Changes: a field that changes right after the page starts counts as changed. `$commit(saved)` takes the state that you sent, so what was typed while the request ran stays unsaved and the guard still asks. Use it like this: `const sent = form.$snapshot(); await api.save(sent); form.$commit(sent)`. `$commit()` works as before.

Changes: a `resource` with a fixed `key` and a changing source fetches again, and development says what to write. With `cacheKey` it keeps a result and a saved copy for each value of the source. It showed the first value's result for all of them.

Changes: an app with a store loads other `client code` than before, `at most 0.2 KB more` with Brotli.

- **Back and forward.** A store whose page the browser kept reads its saved copy again when the page is shown, with every storage and whatever `sync` says. A wizard in session storage lost the answers of its next page when the visitor went back and corrected something.
- **Several tabs.** A change from another tab, the server's values and the saved copy no longer count as an edit. With two tabs open, quick changes to a list or an object could be undone by the other tab, and each page load saved the store again.
