---
"fyrqo": patch
---

Changes (Apps): with `pwa`, the pages of a signed-in visitor are not kept for offline any more, so none of them is left on the device when they have signed out. The server says `private` of a page that read the session or a cookie, set one, or is behind a guard, and the worker stores no such page. The start page and the other `precache` pages are stored as everybody gets them, without the visitor's cookies. A redirect, 401, 403, 404 or 410 takes the older copy of a page away.

**What to do:** give a page that everybody may have although it looks at the session or a cookie, or has a guard, `export const cache = 'public, no-cache'`, above all the start page and the fallback. For an app whose users need their own pages on the way, set `pwa: { offline: { keepPersonalPages: true } }`, and read in the PWA guide what it risks. The pages go when the visitor signs out.

Changes (Apps): the service worker stores pages and files only. A download was stored a second time in full, each one, until the next build. A picture without an extension in its address (`/api/photo/3`) is not kept either. Of the pages visited, the last 100 stay, with 25 MB together, and of the files they show as many again.

**What to do:** set `offline.maxEntries` and `offline.maxBytes` for other limits.

Changes (Apps): the worker (`/sw.js`) is written without its comments and with short names. With all that is new here it is about as large as before: 2.7 KB compressed.

Changes (Apps): a new version is stored completely before the one before it goes. When the connection was lost, or the server was still starting, while the new worker installed, the app was left without its start page and its offline page until the next build. Now the old version goes on with all it has, and the browser tries again later. On a full disk, what was visited with the old version makes room for the new one.

Changes (Apps): in Firefox the start page of an app with languages opens offline, before a first visit too. The worker did not find its copy there and showed the fallback.

Changes (Apps): with client navigation, a link to a page that is not stored shows the `fallback` page at the address that was asked for. The address changed to that of the fallback, and a reload with the network back still said that there was none.

Changes (Apps): a link that is pointed at without a network, and opened when it is back, shows its page as it is now. The browser, or the client router, had made the page ahead: from the stored copy, or as the `fallback` page.
