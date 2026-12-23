---
"fyrqo": patch
---

Saved state survives Back, other tabs, slow storage and undo.

Changes (State): the storage of a store's `persist` gets one write at a time, and the next one holds the newest state. If a storage of your own counts or logs each `set`, it sees fewer calls. When the visitor leaves the page, the waiting write starts at once.

Changes (State): with `history()`, loading a saved copy is no step any more, and a step goes back over the fields it changed only. The first undo after opening a page could empty a document and save the empty one.

Changes (State): a field of a store that changes right after the page starts counts as changed. `$commit(saved)` takes the state that you sent, so what was typed while the request ran stays unsaved, and leaving the page still asks. Use it like this: `const sent = form.$snapshot(); await api.save(sent); form.$commit(sent)`. `$commit()` works as before.

Changes (State): a `resource` with a fixed `key` and a changing source fetches again, and development says what to write. With `cacheKey` it keeps a result and a saved copy for each value of the source. It showed the first value's result for all of them.

Changes (State): `$ready` of a store waits for a `schema` that answers with a promise. Its values arrive with it.

**What to do:** in a loader or an action that uses a `session` store with such a schema, wait for `$ready` before you read the store. The session is saved only when the values changed.

Changes (State): an app with a store loads other `client code` than before, `at most 0.4 KB more` with Brotli.

- **Back and forward.** A store whose page the browser kept reads its saved copy again when the page is shown, with every storage and whatever `sync` says. A wizard in session storage lost the answers of its next page when the visitor went back and corrected something.
- **Several tabs.** A change from another tab, the server's values and the saved copy no longer count as an edit. With two tabs open, quick changes to a list or an object could be undone by the other tab, and each page load saved the store again. A field that holds `NaN` is saved and sent once, not after each change of another field.
- **Several server instances.** An `app` store with `sync` and `persist` no longer sends the copy it reads at its start to the other instances as a new change, which could take back what they had just changed.
- **A schema that answers with a promise.** What it lets through is no edit: it isn't saved again, sent to other tabs or counted as an unsaved change. The last of two quick changes from another tab stays, and an early edit no longer replaces the rest of the saved copy.
- **A store that ends early**, before its copy was read, still saves what was changed, together with the rest of the copy.
