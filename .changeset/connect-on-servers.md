---
"fyrqo": patch
---

Changes (API): `connect()` does nothing while a server renders a page: no request, no socket, no error. An island that connects as it renders, or at the top of its file, used to fail its page or to leave connections open on the server. Now the page shows the state `connecting`, and the browser connects.

**What to do:** if a component waited for a channel's answer while it rendered on the server, load that data in the page's `loader`: there is no answer any more.

Outside a browser `connect()` without `baseUrl` no longer throws. Nothing connects, and its calls reject with a `ChannelError`. With `baseUrl` it connects from scripts, endpoints and other servers as before.

The realtime guide now shows `connect()` in `onMount`, with its clean-up.
