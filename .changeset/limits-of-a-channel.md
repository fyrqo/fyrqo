---
"fyrqo": minor
---

Changes (Data): a channel can limit its visitors. `export const rateLimit = { limit: 30, window: 10 }` in `src/channels/chat.ts` allows one visitor 30 messages in 10 seconds, and `export const connections = { limit: 5 }` five open connections at once. `key` is `'ip'` (default), `'session'` or `'global'`. A message past the limit does not reach its handler: the call rejects, or `onError` gets, a 429 with `retryAfter`. A connection past the limit is refused with 429 and `Retry-After`, and the client tries again. Each server process counts for itself, and on Cloudflare Workers each room. TypeScript and Rust servers do the same.

**What to do:** nothing, unless a channel already exports an object named `rateLimit` or `connections`: it was ignored and is a limit now, so rename it if it was not meant as one.
