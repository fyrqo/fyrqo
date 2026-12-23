---
"fyrqo": patch
---

With client navigation, a custom element in a layout (the app shell, the side bar or the header of a component library) stays when another page opens, and on `refresh()`. The menus, listeners, scroll positions and drafts in it stay too. Only what the server changed is written into it: the page, the link that is current, a text, an attribute that the element observes. Before, any change of its markup started it again, with everything in it: with an app shell around the page, that was the whole page on every click.

Changes (Pages): with client navigation, a custom element in a layout goes on from page to page, where its `connectedCallback` ran again before when its markup changed. One in the page itself still starts again when its markup changes, and so does one in a layout whose changed attribute is not in its `observedAttributes`.

**What to do:**

- An element in a layout that reads the address when it is connected, for example to mark the current link, has to follow the address as well: listen to `fyrqo:navigate-end` on `document`. Prismora's `<pm-nav auto-current>` follows it by itself from 0.17.0 on. With an older version, call its `syncCurrent()` then.
- An element in a layout that has to start again for another record gets an `id` that names the record.
- An element in a layout that prepares its children only when it is connected has to look again when they change (`slotchange`). Or give it an `id` that changes with them, so that it starts again.
- What such an element shows over the page from its shadow root, a modal dialog or a popover, closes when another page opens, as before. An overlay of another kind is the element's to close: listen to `fyrqo:navigate-end`.

A `<template>` whose content changed is now the new one after a page change, and a custom element whose code arrives between two pages shows the page that is open.

Changes (Pages): an app with client navigation loads other `client code` than before, `at most 3.2 KB more` with Brotli. About 2 KB of it is in the router: what keeps islands, elements, forms, the focus and what other scripts added over a change of page. The rest is in the stores and the islands.
