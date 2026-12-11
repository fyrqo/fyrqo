---
'fyrqo': minor
---

Server-only code and public environment variables (RFC 0015). The build now keeps the line between server and browser code, and [Server and browser code](https://www.fyrqo.com/docs/server-and-browser-code) lists exactly what the browser receives.

- **Server-only modules.** A module is server-only when its file name ends in `.server.ts` or `.server.tsx`, when it is in `src/server/` (`serverOnly.dirs` changes the folders), when it imports the new marker `'fyrqo/server-only'`, or when it is `fyrqo/server`, `fyrqo/openapi` or an adapter. If an island reaches one, `fyrqo build` and `fyrqo dev` fail and print the import chain from the island to the module. `node:` and `bun:` built-ins fail the same way. A page file may still import them for its `loader`, `action`, `head` or `search`: those exports are removed from the browser build first (`search` is new on that list, so a page with a `search` schema and an island no longer ships the schema builder). Type imports are always fine.
- **Public environment variables.** `import.meta.env.FYRQO_PUBLIC_X` works in any code and is inlined at build time, in server and browser code, on both runtimes (`env.publicPrefix` changes the prefix). Any other `import.meta.env.X` or `process.env.X` in your browser code fails the build, naming the variable and the file; `import.meta.env.DEV` and `process.env.NODE_ENV` stay.
- **Declared variables.** `env: { public: { NAME: { required: true } }, server: { NAME: { required: true } } }` in `fyrqo.config.ts`: `fyrqo sync` types the public ones (`.fyrqo/types/env.d.ts`), a required public variable that is missing fails the build, and a required server variable that is missing stops the server at start, naming every one that is missing, in `fyrqo preview`, the Bun, Node and Deno servers and the Rust binary.
- **Secret scan.** After the browser build, its files are searched for the values of your server variables (declared in `env.server`, or defined in your `.env` files; set at build time, 8 characters or longer: `env.scanMinLength`). A match fails the build, naming the variable and the file, never the value. `env.scan: false` turns it off.
- **Large island props.** An island whose props serialize to more than 16 KB gets a warning in dev, on both runtimes: props are in the HTML of every page that renders the island. `app.islands.propsWarn` sets the size in bytes, and `0` turns the warning off.

**Upgrading.** These builds worked before and fail now, each with a message that says what to change:

| Your app | Now | Do this |
| --- | --- | --- |
| An island (or a module it imports) imports a `*.server.ts` file, a module in `src/server/`, `fyrqo/server` or `fyrqo/openapi` | The build fails with the import chain | Load the data in the page's loader and pass it as props, or fetch it from an endpoint. A helper both sides need moves out of the server-only module |
| An island imports `node:` or `bun:` built-ins | The build fails with the import chain | Keep that code in a loader or an endpoint |
| Browser code reads `process.env.X` or `import.meta.env.X` (it was `undefined` or threw in the browser) | The build fails, naming the variable and the file | Rename a public value to `FYRQO_PUBLIC_X` and read `import.meta.env.FYRQO_PUBLIC_X`; read anything else on the server |
| A value from your `.env` file is written into island code | The build fails, naming the variable | Keep it on the server; if it is public, name it `FYRQO_PUBLIC_…` |
| `src/server/` holds modules that islands import on purpose | The build fails with the import chain | Move them, or set `serverOnly.dirs` to other folders (`[]` for none) |
