---
"fyrqo": patch
---

Stored sessions (`store: 'kv'` or a store of your own) keep the changes of requests that come at the same time. Before, the slower of two requests lost its change without a word, for example a cart entry added while another tab saved a setting. A `regenerate()` could be lost the same way: the sign-in answered 200, but without the new cookie. Now each request applies its own changes, the keys it set or deleted, to the newest stored data, and its `regenerate()` or `destroy()` happens whatever others have written, on both runtimes.

- A change that comes after another request ended the session is still not kept, so a session that ended never comes back. The log now says so.
- A request waits at most five seconds for another one that writes the same session.
- When the store fails to prolong a session that the request did not change, the request goes on and the log says so once. Before, it was a 500. A changed session that cannot be stored is a 500 as before.

Changes (Requests): when sessions are kept on the server (`store: 'kv'` or a store of your own), of two sign-ins at the same moment (a double click) each answer now has a session of its own. The first one holds the values of the old session too, the later one only what that request set. Before, the answer to the later one had no cookie. A visitor who was signed in before and signs out stays signed out, also when a slower request gives the session a new id.
