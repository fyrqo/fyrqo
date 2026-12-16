---
'fyrqo': minor
---

Each page can load only its own CSS (RFC 0009), opt-in with `css: { split: true }`. The build writes a shared stylesheet (`src/app.css`, the root layout's CSS, the error, not-found and loading pages' CSS, and files more than `css.shared` of the routes use, half by default) and one per route with the rest of the CSS its layouts, page and components import. A page links the shared sheet, then its own; small sheets are inlined, each on its own. Both runtimes write the same links. The client router loads the next page's new stylesheet before it swaps (at most `navigation.cssTimeout`, 3 seconds by default) and prefetching fetches it ahead. The build warns when two files that style the same selector reach a page in another order than one stylesheet had them (`css.warnConflicts: false` turns it off). Off by default: one stylesheet, as before, and the client router without the code for it (its size unchanged).
