---
"fyrqo": patch
---

`fyrqo build`, `preview`, `start`, `deploy`, `config`, `resources`, `routes` and `jobs` now work as `production` when the environment does not set `NODE_ENV`, and read `.env.production` instead of `.env.development`. `fyrqo dev` and the other commands work as `development`. The command sets `NODE_ENV` to match, so `fyrqo.config.ts` sees it.

- **Check your build's values.** A build that ran without `NODE_ENV` took the values of `.env.development`, public variables included. It takes those of `.env.production` now. Values needed in both modes belong in `.env`. To build with the development files, run `NODE_ENV=development fyrqo build`.
- **`NODE_ENV` in your config.** `process.env.NODE_ENV` was `undefined` in `fyrqo.config.ts` when nothing set it. It is `production` or `development` now.
- A `NODE_ENV` line in a `.env` file no longer changes what a command does. Set it in the environment.
- With `bun --env-file=.env.staging ./node_modules/.bin/fyrqo build`, the variables of that file win, and the app's own files add the others. Before, only that file was read.
- `fyrqo jobs send` and `fyrqo jobs retry` work on the queue of the production `DATABASE_URL` too. For the development one, run them with `NODE_ENV=development`.
- `fyrqo build` and `fyrqo jobs` print the mode, the files they read and the variables that the environment itself sets over them.
- The processes a command starts get the same values: the commands of `types.generate`, the translation command of `i18n`, and each app of `fyrqo sync --workspace`, which no longer sees the variables of the workspace's own `.env` files.
- A server started with `bun dist/index.js` still gets its files from Bun. Start it with `NODE_ENV=production bun dist/index.js`. It warns when `NODE_ENV` is not set and there is a `.env.development`.
