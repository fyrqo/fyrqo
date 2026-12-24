---
"fyrqo": patch
---

Changes (API): pages of the origins in `app.trustedOrigins` can use a channel over SSE as they could over WebSocket. Its address answers them with CORS headers, with credentials, and the client sends the visitor's cookies. The `cors` rules of its path no longer count there.
