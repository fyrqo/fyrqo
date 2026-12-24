---
"fyrqo": patch
---

Changes (Build): `fyrqo build` stops when a route file, a channel or `src/hooks.ts` exports its access check under a name that is a letter off (`gaurd`, `befor`, `middleware`), and when a file with one is not read (`+Layout.tsx`, `src/hooks.tsx`, `src/middleware.ts`). Until now it said nothing and the check never ran. It stops for a `+server.ts` without a method, a handler that returns `{ … }` instead of `json({ … })`, a `guard` that is a list, and a rule of the wrong shape, such as a `rateLimit` without `window`, which limited nothing. A server that starts checks the shapes too.

**What to do:** use the name or the shape that the message gives. It names the file and the line.

Changes (Build): `fyrqo build`, `fyrqo dev` and `fyrqo check` warn about other names that nothing reads: exports such as `laoder`, a layout's `rateLimit` (it goes in `rules`), route files such as `+Page.tsx` or an `about/page.tsx` that nothing imports, folders such as `:id`, and jobs and channels in a folder of their own. They also warn about `window` and `document` in code that a server runs.

Changes (Build): every command stops when the config is `fyrqo.config.js`, `.mjs` or `.mts` and there is no `fyrqo.config.ts`. The options in such a file never counted.

**What to do:** rename the file to `fyrqo.config.ts`.

Changes (Build): `fyrqo check` goes on after a problem in the setup, such as a `.env` that git would commit, and lists the errors in the code too. It also names `.ts` files that do not compile. The MCP tool `check` finds a file by an absolute path or one that starts with `./`, and says which files it did not look at.
