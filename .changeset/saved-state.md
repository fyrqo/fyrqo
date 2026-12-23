---
"fyrqo": patch
---

Saved state survives Back, other tabs, slow storage and undo.

- **Back and forward.** A store whose page the browser kept reads its saved copy again when the page is shown, with every storage and whatever `sync` says. A wizard in session storage lost the answers of its next page when the visitor went back and corrected something.
- **Several tabs.** A change from another tab, the server's values and the saved copy no longer count as an edit. With two tabs open, quick changes to a list or an object could be undone by the other tab, and each page load saved the store again.
- **Undo.** With `history()`, loading a saved copy is no step any more, and a step goes back over the fields it changed only. The first undo after opening a page could empty a document and save the empty one.
- **Unsaved changes.** `$commit(saved)` takes the state that you sent, so what was typed while the request ran stays unsaved and the guard still asks. Use it like this: `const sent = form.$snapshot(); await api.save(sent); form.$commit(sent)`. `$commit()` works as before. A field that changes right after the page starts now counts as changed.
- **Slow storage.** A driver gets one write at a time, and the next one holds the newest state. If your driver counts or logs each `set`, it sees fewer calls. When the visitor leaves the page, the waiting write starts at once.
- **`resource` with a source and `cacheKey`** keeps a result and a saved copy for each value of the source. It showed the first value's result for all of them. A fixed `key` with a changing source fetches again, and development says what to write.
