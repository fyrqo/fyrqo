---
"fyrqo": patch
---

A hook written in place in `route({ before: [signedIn, (ctx, { params }) => …] })` has its types also behind one that is written elsewhere. TypeScript said before that its parameters are `any`.
