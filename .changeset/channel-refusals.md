---
"fyrqo": patch
---

Changes (API): a client whose connection the server refuses with a 4xx, such as the 401 of a hook or `join`, stops asking. `state` is `closed`, `onError` gets the problem once, and calls reject with it. When the client router has shown the next page, the client asks once more, unless `reconnect` is `false`. Before, it asked again and again for as long as the page was open.

**What to do:** if your app relies on that, for example to connect after a sign-in without a change of page, call `connect()` again there.

Changes (API): a client finds out by itself that its server is gone. Over WebSocket it expects an answer to each ping, over SSE a sign in twice the time of `realtime.heartbeat`, and it connects again when that is missing. A WebSocket that has not opened after 5 seconds counts as failed, and with `transport: 'auto'` the client then tries SSE, after every failed attempt and not only the first.

Changes (API): the first message of an SSE connection to a channel also says how often the server gives a sign, `{"t":"hello",…,"heartbeat":25000}`. A client that you wrote yourself can leave it unread.

An error that your `on`, `onState` or `onError` functions throw no longer stops the client or its other listeners. It is reported like any uncaught error.
