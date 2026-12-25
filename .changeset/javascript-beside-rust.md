---
"fyrqo": minor
---

Rust builds keep going when server code calls an npm package. The call stays JavaScript, the rest of the file is compiled, and the server runs that JavaScript in Bun beside it (`dist/server/beside.js`). The build lists each piece that stays, with its line and its reason. `backend: { javascript: 'refuse' }` stops the build there, as before. Apps whose server code compiles as a whole are not changed and need no Bun. Desktop, mobile, Cloudflare Workers and Windows still refuse such code.
