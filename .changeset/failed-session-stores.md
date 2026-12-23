---
"fyrqo": patch
---

A session store that fails is told like every other error: `handleError` hears of it, and a browser gets the app's error page.

Changes (Requests): a request whose session cannot be read or written still answers `500`. A browser now gets the app's own `+error` page, and a client that asks for JSON gets `{"status":500,"message":"Something went wrong"}`. Before, both got a bare HTML page.

Changes (Servers): `handleError` in `src/hooks.ts` is called when the session store fails, with `where: 'request'`, and the line in the log has the path and the id of the request. Before, it was not called and the log named no request.
