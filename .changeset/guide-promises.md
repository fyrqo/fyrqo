---
"fyrqo": patch
---

Where the guide and the code said two things, both now do what the guide says.

Changes (Data): a new SQLite file gets its folder, on both servers: `path: 'data/app.db'` works in a fresh checkout, where the first query failed.

Changes (State): on the server, `$hydrated` of a store in IndexedDB, or behind a driver of your own, is `false`, as it is in the browser until the copy has been read. So the page arrives with what the app shows meanwhile, such as a skeleton. It arrived with the empty state, and changed when the scripts ran.

Changes (Requests): `fyrqo dev` holds `server.limits.bodyBytes` (10 MB by default) as the built server does, and names the option when a body is larger. `fyrqo routes` says which `bodyLimit` of a route is above it and never counts.

Changes (Requests): a JSON 404 of an address that no route has says `Cache-Control: no-store`, as the 404 page does. A cache in front of the app kept it for minutes, also for a file that the next release has.

Changes (Servers): a server that is started with the variable `FYRQO_MODE` says that it is gone, and what to use now. It did nothing, without a word.
