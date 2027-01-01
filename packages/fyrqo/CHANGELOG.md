# fyrqo

## 0.44.0

### Minor Changes

- e847745: The coding agent you are signed in to drafts your catalogs: `i18n: { ai: { include: ['src/**'], provider: { agent: 'codex' } } }`, or `'claude'` (RFC 0060). `fyrqo i18n translate` runs it in an empty folder, with the texts, notes and glossary of a batch and no file of the project, and checks its answers as those of every provider. Static sites then build without a translator. `provider: mozilla()` drafts with a translation server of your own.
- e847745: Pages with text from a database in every language (RFC 0059): `export const after = [livePages({ translator: mozilla() })]` in a page or a layout takes the sentences out of a finished page, has each translated once, keeps them in `ctx.kv`, and puts them in. The first reader gets the original at once. After an edit only the sentences that changed are translated again. Translators get sentences, never HTML. With `pages` it is the `handle` of `src/hooks.ts` instead. It works on TypeScript servers, in Workers, and beside a server in Duoryn.
  
  `fyrqo translator` is a translation server of your own with the models Firefox uses, free and without another service: `MOZILLA_KEY=… fyrqo translator --host 0.0.0.0 --languages de,ta`. `mozilla()` finds it by `MOZILLA_URL` and `MOZILLA_KEY`, also from the variables of a Worker. `libreTranslate()` asks a LibreTranslate server, and any other service is a function. The guide is at [Text written after the build](https://www.fyrqo.com/docs/i18n#text-written-after-the-build).
  
  Changes (Languages): the second argument of a `TranslationProvider` has one more field, `platform`: the host's bindings when a page is translated, `undefined` in `fyrqo i18n translate`.

## 0.43.0

### Minor Changes

- 89f55b3: Changes (Languages): Duoryn runs natively on Linux servers with ARM64, with glibc and with musl (Alpine). `--runtime duoryn` makes a server there, and with the TypeScript runtime the functions of `.duo` files run as a program beside it, where they were WebAssembly. A build on another machine makes it too: `fyrqo build --system linux-arm64`.
  
  **What to do:** build such an app with Duoryn 0.21.0 or newer. An older one stops the build for ARM64 and says so; for x86-64 nothing changes.

## 0.42.0

### Minor Changes

- 014624a: Two static apps can share one address: `services: { admin: { into: 'web' } }`. `fyrqo build` puts the pages, files, header rules, redirects, 404 page and sitemap of `admin` into the build of `web`, each with its own security policy. `fyrqo preview web` serves both.
- 014624a: `cors({ origins, originsEnv: 'APP_ORIGINS' })`: the host names the origins. Where the variable is set, its origins take the place of those in the config, so one build serves a trial address and the live one. It holds for answers, preflights, forms and channels, on the JavaScript, Rust and Duoryn servers, and in `rules.cors` of a path or a route.
  
  A `cache` rule that keeps answers out of caches (`cache: false`, `'no-store'`, `'private'`) now holds for errors as well. What a handler, a guard or a hook threw had no `Cache-Control` (a 401, 403 or 429), or only `private`.
  
  Changes (Requests): With `cache: false` in the rules of a path or a route, an error there is sent with `Cache-Control: no-store`, and with `cache: 'private'` as `private`. Before, only what the handler returned had it.
- 014624a: `fyrqo dev` tries the Content-Security-Policy of your build. It sends the policy as `Content-Security-Policy-Report-Only`, so nothing is blocked, and says what the build would refuse: HTML from a string, `eval` and inline scripts in the error overlay with the line of your source, an address that no directive names in the console. Before, a page could work in development and lose its drawings in the build. `fyrqo build` names the lines of browser code that write HTML from a plain string when the policy asks for Trusted Types.
  
  Changes (Build): `fyrqo dev` sends `Content-Security-Policy-Report-Only` when `csp` has a plain value.
  
  **What to do:** nothing. `csp: { preview: true, production: true }` sends no policy in dev, as before.
- 014624a: Each result of `ctx.db.batch()` has the `rows` of its statement, on SQLite and D1, on the JavaScript and Rust servers (RFC 0058). Several lists are one trip to the database: `const [orders, open] = await ctx.db.batch<[Order, Count]>([…])`, then `orders.rows`. A `RETURNING` gives its rows too.
  
  Changes (Data): a result of `ctx.db.batch()` has one more field, `rows`.
  
  **What to do:** nothing in an app. A database driver of your own with a `batch` returns `rows` in each result, `[]` for a statement without any. `databaseConformance` checks it.
- 014624a: Changes (Build): an app sees the types of another app's API, not its source (RFC 0055). `fyrqo sync`, `fyrqo dev` and `fyrqo build` have your TypeScript write declarations of each app's endpoints, with the options and the global types of that app, and the generated project of each other app refers to them. The caller no longer needs the API's `Env`, and does not check its files with its own compiler options. In an editor, a change of a schema still shows in the caller at once.
  
  **What to do:** where an app has a `tsconfig.json` of its own, name the apps it calls: `"references": [{ "path": "../../.fyrqo/services/api/tsconfig.client.json" }]`. Run `fyrqo sync` before `tsc -p`.
  
  Changes (API): the helper types take a route of another app: `ResponseOf<Services['api'], '/users/[id]'>`, with a method or a status after it. So do `Params`, `Query`, `Body`, `ErrorOf`, `RequestOf`, `ApiResult`, `ApiErrorOf` and `isApiError`.
  
  `createClient({ init: { credentials: 'include' } })` sends the visitor's session cookie to an API on another origin. `init` takes what goes to `fetch` with each call. The guide [APIs and services](https://www.fyrqo.com/docs/services#the-visitors-session) shows both sides.
  
  What a function beside your endpoints returns has a public name, also without a type written by hand: `ProblemResponse` of `problem()` in `fyrqo/openapi`, `ClientCall` and `ClientVerb` of a client in `fyrqo/client`, `Jobs` and `ServerChannels` in `fyrqo/server`. TypeScript wrote no declaration for a file with such a function. When it still cannot, `fyrqo sync` names that file and what TypeScript says of it.
- 014624a: Changes (API): after `error instanceof ApiError`, `error.problem` is `unknown` and no longer `any`.
  
  **What to do:** where the type check now stops, name the endpoint: `isApiError<'/api/users/[id]'>(error)` types `problem` by `status`. `isApiError(error)` alone gives the fields of any problem.
  
  `isNetworkError(error)` from `fyrqo/client` says that no answer came to a call, in the same way in each browser. A timeout, an aborted call and an answer of the API are not network errors.
  
  When `auth.challenge` of the typed client waited longer than the `timeout`, for a sign-in dialog say, and then returned `false`, the call failed with a `TimeoutError`. It now fails with the 401.
  
  Changes (API): an app that calls its API with the typed client loads other `client code` for it, `at most 0.1 KB more` with Brotli.

### Patch Changes

- 014624a: Content that is written out in quotes is in the element: `<p innerHTML="<b>1</b>" />` and `<p textContent="1 of 2" />` drew an empty element with an attribute of that name. Only the form with braces worked. Written-out HTML is now part of the page's template, so a policy with Trusted Types does not refuse it in an island either.
- 014624a: `event.detail` of an element's event has the type that the package's `custom-elements.json` names, also one of the package's own: with `type.references` in the manifest, `on:pm-move` of a board gives a `KanbanMove` without a cast. Types inside types, lists of values and unions are read whole; before, a detail with an object in it was cut at its first comma. A name that the manifest does not place stays `any` inside an object, and `unknown` by itself.
- 014624a: Changes (Languages): the functions of `.duo` files are compiled into a Rust server, a Rust Worker and a Tauri app with Duoryn 0.21 too.
  
  Its libraries have a new form, which Fyrqo did not know: a Rust server ran the functions in a program beside it, and the builds for a Rust Worker and for Tauri stopped. Everything else works with 0.20 and 0.21 alike.
- 014624a: Changes (Hosts): each path is in the `_headers` of a build once, with all that the build's rules and your own file say of it.
  
  Cloudflare Pages reads only the last block of a path. With a rule for `/**` beside `security`, or a `/*` in your own `public/_headers`, the pages were sent there without the headers of the first block, such as the Content-Security-Policy. The servers were not affected.
  
  **What to do:** build and deploy again when your site is on Cloudflare Pages. When your own `public/_headers` sets a header that `security` sets too, take it away first (`! X-Frame-Options`): the host joins two values.
  
  Changes (Hosts): on Cloudflare Workers, the `cache-control` of the files in `/_fyrqo/` has its value once. With rules for `cache` in the app it was there twice.
  
  Changes (Hosts): in the file `/_headers`, a path `/…` that had two blocks has one.
  
  Changes (Hosts): in the file `/_headers`, the lines for `Cache-Control` stand in the one block of their path.
- 014624a: `href()` gives the address that answers. With `app.trailingSlash: 'always'`, `href('/contact')` is `/contact/`, in pages, islands and on a Rust or Duoryn server alike. It gave `/contact`, and each click on such a link went through a redirect.
  
  Changes (Pages): with `app.trailingSlash: 'always'`, links made with `href()` end with the slash.
  
  **What to do:** if your code adds the slash to a link of `href()` itself, take it out.
- 014624a: A build no longer writes empty scripts. The bundler left one for each stylesheet that several islands import. No page asked for them, but they were deployed, and counted among the files of the report.
- 014624a: The `404.html` of a static site comes from the `+404.tsx` of the deepest folder that holds every page. An app whose pages are all under `/admin` has it in `routes/admin/+404.tsx`, and the host got an almost empty page of 200 bytes instead, without a word from the build.
- 014624a: `ParentProps` without a type argument takes children: `(props: ParentProps) => …` compiled, but `<Frame>text</Frame>` did not.
- 014624a: Changes (Pages): a press during an animated page change goes to the link, button or field under the pointer.
  
  Browsers show pictures of the page while a View Transition runs and give a press to the page as a whole: for about a quarter of a second after each page change nothing reacted. Now the press ends the animation and counts, on every page with an island or the client router.
  
  Changes (Pages): an app with islands or the client router loads other `client code`, `at most 0.3 KB more` with Brotli.
  
  Changes (Pages): the loader in the page, `<script…>`, has the code for this in it.
- 014624a: `fyrqo routes` shows the `summary` of each method of an endpoint, from `route()` or from its contract.
- 014624a: - `fyrqo sync` and `fyrqo build` write the types of a named app's adapter, such as `Env` and `Platform.env` on Cloudflare. Only `fyrqo dev` did, so `fyrqo sync && tsc -p services/api` stopped in a fresh checkout with `Cannot find name 'Env'`. `fyrqo sync` also writes the locales and the `bindings` of each named app.
  - `fyrqo sync` says when the typed client of an app stays empty because its hooks answer for an API that Fyrqo cannot see, and the generated `services.d.ts` says it at that app. The guide [Bring an existing API](https://www.fyrqo.com/docs/existing-api#types-for-its-callers) shows how its callers get types.
- 014624a: - `fyrqo sync` and `fyrqo check` note an API of the project whose endpoints all return a plain `Response`: `createClient` then knows its addresses and not its answers. `fyrqo check` also notes an API that answers in its hooks. In the JSON of `fyrqo check` these have the level `note`, and the exit code stays 0.
  - The `AGENTS.md` of a new app says how to call an API with end-to-end types.
  - `fyrqo doctor` and `fyrqo check` compare the route types of a project with named apps with the routes of all of them. They said they were old, also right after `fyrqo sync`.

## 0.41.0

### Minor Changes

- 4e17230: Changes (Pages): with `app.trailingSlash: 'always'`, the `url` that `head` gets ends with the slash, on every server. A canonical link made of `url.pathname` named an address that only redirects. `ctx.url` everywhere else and `ctx.path` are as before.
  
  **What to do:** if your `head` adds the slash itself (`${url.pathname}/`), take it out.
- 4e17230: Changes (Pages): `app.site: 'https://acme.dev'` says once where the site runs (RFC 0054). Each page gets its canonical link from it, with the slash of `app.trailingSlash`, unless its `head` has one. The build writes a `sitemap.xml` of the prerendered pages, without those with `noindex`, unless the app has one itself. Before, both came with `i18n` only. `i18n.site` and `og.site` take it as their default, and a prerendered page has it in its `url`.
  
  A site with `i18n` and `routing: 'none'`, whose languages share their addresses, gets a `sitemap.xml` too. With `i18n.site`, a route of your own at `/sitemap.xml` that a server answers is no longer hidden by the file that the build writes.
- 4e17230: Changes (Pages): the elements of every package in your `package.json` that declares a `customElements` manifest are typed in JSX, also
  when a page imports them itself and `elements` does not name them: `<pm-badge tone="succes">` is a type error with the
  right word beside it. An attribute also takes a function or a signal, a number as text and a list as JSON. A manifest
  that cannot be read types nothing and stops no build.
  
  **What to do:** run `fyrqo sync`. A value that TypeScript knows as `string` only, where an element lists its values,
  needs those values as its type (`as const`, or the type the package exports).
- 4e17230: `fyrqo build --report files` says why each island is one, and how much JavaScript it adds: the event, `ref`, `signal()`,
  hook or directive that makes it an island, with its line, the size that only this island brings, and the file or package
  that most of it comes from. `loading.json` has all of it under `islands`.

### Patch Changes

- 4e17230: A function that only the browser calls, such as `onMount(mountMap)` with a `mountMap` that uses `document` in a file of its
  own, no longer stops a build for Rust. The build still says so where a loader, an endpoint or a component calls it.
- 4e17230: Changes (Rust): an island with functions on its tags, as in `<p title={() => name.value}>{() => name.value}</p>`, is drawn by the server. Before, the Rust server sent its place empty, and the browser drew it.
  
  A Duoryn server draws such an island too. Before, its page stayed JavaScript.
- 4e17230: A constant that an app only reads, such as a table of icons behind `paths[name]`, stays in the Duoryn server, whatever other
  code of the app does to objects that look like it. Before, one line such as `store[key] = value` in any file could keep the
  pages that read the table in JavaScript.
  
  <!-- docs: none, the guide describes the rule for constants that may be changed, which stays the same -->
- 4e17230: `backend: { javascript: 'refuse' }` works with `--runtime duoryn` too: the build stops when a route or a part of one would be left to the JavaScript, and names each with its reason. Until now only a Rust server kept to the option, and a build for Duoryn went on without a word. The guide says what the author of a package with a Duoryn form has to know about calls at the same time.
  
  Changes (Build): `fyrqo build --runtime duoryn` stops in an app with `javascript: 'refuse'` when some of its code stays JavaScript.
- 4e17230: TypeScript accepts a signal as a child, `<p>{count}</p>`, as the guide shows it. It worked before, and the type refused it.
- 4e17230: Changes (Rust): a signal that a component hands on is a signal there too. `<Half count={count} />` with `count.value` inside, `const ui = { count: signal(1) }` with `ui.count.value`, and a signal in a list or as an argument were read as nothing on the Rust server, so the page came without their values until the browser took over.
- 4e17230: Changes (Build): the `404.html` of a static site is made for the address `/404`. A `head` function that writes its `url` into a link or `og:url` put `/__fyrqo_404__` there, a name of Fyrqo's own. In an app with a route such as `/[year]` or `/[...rest]`, that route's page became the `404.html`; now it is always the page for an address without a route.
  
  `fyrqo preview` of a static site takes the headers of a build that ran beside it. It kept those it started with, and their Content-Security-Policy refused the scripts of the new pages until it was started again.
  
  `fyrqo dev` of a static site no longer says how much of the app stays JavaScript on the compiled servers: a static host runs none.
  
  Tests with `fyrqo/test/dom` keep the timers of the runtime. A server started in the same process, such as Miniflare's, stopped with `.unref is not a function`.
  
  `fyrqo <command> --help` tells of that command and the options it reads. It printed the help of all of them.
  
  The build warns when a font of `og.fonts` is a variable one. Preview pictures show it in one weight, whatever the card asks for.
  
  The static build reads `public/_redirects`. It warns about a rule that leads to an address without a file, and about one for the address of a page: Cloudflare Pages never shows that page, and Netlify never follows that rule.
- 4e17230: A saved store with a `URL` field keeps its tabs in step. A browser copies no `URL` to another tab: the write was saved, but the other tabs got none of its fields, the page reported a `DataCloneError`, and the next write of another tab put the old values back.
  
  Changes (State): the `client code` of a page with a saved store sends a write that a browser can't copy to another tab in its serialized form.
- 4e17230: - With `app.trailingSlash: 'always'`, `og:url` is the address with the slash. The other one only redirects.
  - `css.split` warns about two files only when both set the same property of a selector, and names it. Two components with private properties of their own on `:root` are no conflict.
  - The types of a service know its `worker.ts`, which an editor checked with no types of the app.
  - A card of `og` keeps a `;` inside of a text or a `url(…)` in its styles.
  - A build over `budgets.clientJs` names the pages and files with the most JavaScript, and `budgets.pageJs`, the limit for one page.
  - `fyrqo doctor` compares the route types with the routes, not their dates. After an edit of a page it said they were old, and `fyrqo sync` did not change that.
  - Guides: [Bring an existing API](https://www.fyrqo.com/docs/existing-api) for one made with Hono, Express or a Worker, structured data in a page, and the Bun version that Cloudflare builds need.

## 0.40.0

### Minor Changes

- d116ee8: Changes (Servers): on `--runtime duoryn`, no process of the program waits any more for a route that stays JavaScript. A worker hands the request over and is free for the next one, and the answer goes to the visitor from two processes that read all of them, also a stream or a large file, no faster than the visitor takes it. On a full machine it also waits for its turn there. On a server with four processors that is 47,000 small answers of JavaScript a second instead of 31,000, and 1,000 open streams need no process each. Uploads over 64 KB, WebSockets and requests with an unusual `Host` go over HTTP as before. Such a server needs Duoryn 0.20.0 or newer, and the build says so with an older one.
  
  **What to do:** get the portable edition of 0.20.0 and name it in `duoryn.compiler`, also in your CI.
- d116ee8: An object that a package has in Duoryn as well may have parts that are properties. With `"parts": ["guests"]` in its `fyrqo.native`, `await ctx.platform.env.DB.guests.pass(token)` is called by the program itself, also in a hook that runs before the route. Until now only a part that a method gives counted, such as `DB.collection('users')`, and a route with a property stayed JavaScript.

### Patch Changes

- d116ee8: Changes (Rust): code may call a function out of a table or a list. `ops[op](4, 2)`, `rows.map(show[as])` and `const run = ops[op]` with `if (!run) return …` choose by a name that comes with the request, and `rules.filter((rule) => !rule.ok(row)).map((rule) => rule.name)` or `steps.reduce((n, step) => step(n), 1)` go through a list of them. Such code stopped the build before.
  
  Changes (Languages): on Duoryn and Rust, a choice whose value nobody takes is the `if` that it stands for: `open ? add(row) : skip(row)`, `row.open && out.push(row)`, `rows.forEach((row) => row.open && out.push(row))`. Such code was answered by JavaScript on Duoryn before, and stopped the build on Rust.
- d116ee8: Changes (Languages): on Duoryn and Rust, code may use what a change of a `Map`, a `Set` or a list gives: `rows.filter((row) => !seen.has(row.id) && seen.add(row.id))`, `rows.reduce((all, row) => all.set(row.id, row), new Map())`, `new Set(ids).add(id)`, `const size = list.push(row)` and `const cut = list.splice(1, 2)`. On Duoryn, a callback of `map` or `filter` may change a list or a `Set` of the function around it, and `if (open.delete(id))` works. On Rust, so do `forEach()` of a `Map` or a `Set`, and groups that grow in a `Map`: `byKind.get(kind)!.push(row)`. Such code was answered by JavaScript on Duoryn before, and stopped the build on Rust.
- d116ee8: Changes (Languages): on Duoryn and Rust, a sort may take a comparison that has a name, `rows.toSorted(byName)`, or one out of a table of the same file: `const ways = { name: byName, price: byPrice }` with `rows.toSorted(ways[by] ?? ways.name)`, also as `const way = ways[by]` with `if (!way) return …` before the sort. On Duoryn, code may also call a function out of a table, `ops[op](4, 2)`, sort numbers without a comparison, give `json()` a value that may be `undefined`, and take the accents off a text with `title.normalize('NFD').replace(/[\u0300-\u036f]/g, '')`. Such code was answered by JavaScript on Duoryn before, and stopped the build on Rust.
- d116ee8: Changes (Rust): a date in a `const` may change: `day.setUTCDate(day.getUTCDate() + 1)`, `day.setUTCHours(0, 0, 0, 0)` and the other `setUTC…()` methods, and `setTime()`. The build stopped at them before. `setDate()` and the others in the zone of the server still stop it, and the message names the method in UTC.
- d116ee8: Changes (Data): on Duoryn, code may ask whether JSON without a type is there: `const order = await orders.get(id)` of a package's object or `await answer.json()`, and then `if (!order)`, `order === null` or `order ? json(order) : …`. `json(await orders.get(id))` compiles as well where the package gives documents of any fields. Both kept their route in JavaScript before.
- d116ee8: Changes (Languages): on Duoryn, an object with fixed fields counts and collects by a name with a type: `counts[row.state]++` and `lists[row.state].push(row)`. The function of `text.replace(…)` gets the groups of a match, `JSON.stringify()` takes a value that may be missing, and `const { password, ...safe } = user` works on objects from outside, whose other fields stay in `safe`. Such code was answered by JavaScript before. A function with a name and two parameters in `text.replace(…)` stopped the whole build.
- d116ee8: Changes (Servers): on Node, an answer whose text is known before it is sent names its `content-length`, also when the app or the framework changed its headers on the way.
  
  Changes (Servers): on Node, such an answer goes out in one piece. It was sent in pieces, `transfer-encoding`: `chunked`, as an answer of unknown length is.
- d116ee8: Changes (Languages): on Duoryn, `continue outer` and `break outer` of a loop with a label compile, as does a `return` of a `forEach` function from inside of another loop. So do regular expressions with a point that takes part of a text, such as `mail.replace(/^(.)(.*)(@.*)$/, …)` and `color.match(/../g)`: only a request whose text has an emoji goes to the JavaScript. `+text`, `-text` and `+(price * 1.2).toFixed(2)` make numbers as in JavaScript. Each of these kept its endpoint in JavaScript before.
- d116ee8: Changes (Rust): code that becomes Rust uses query parameters as on the JavaScript servers: `ctx.url.searchParams.has('q')`, `getAll()`, `size`, `toString()`, `forEach()`, `for (const [name, value] of ctx.url.searchParams)`, `Object.fromEntries(ctx.url.searchParams)`, `const { searchParams } = new URL(ctx.request.url)`, `new URLSearchParams({ q })` with `set()`, `append()` and `delete()`, and functions with a parameter `(params: URLSearchParams)`. Only `searchParams.get(name)` had a form before, and all of the others stopped the build.
- d116ee8: Changes (Servers): a server with `--runtime duoryn` recovers from visitors who ask again at once after a 503. To refuse them takes time of the machine, and that time counted against the requests that had been let in. So fewer started with each look, which made more refusals. Now it is counted apart, and those let in keep at least half of what the server may use.

## 0.39.0

### Minor Changes

- 55f2ba0: Changes (Rust): everyday code compiles to Rust that stayed JavaScript or stopped the build before. Arrays and objects that a function makes itself can change in place: `push`, `unshift`, `pop`, `shift`, `splice`, `sort`, `reverse`, `sums[kind] = 1`, `delete sums[kind]` and `(byKind[kind] ??= []).push(row)`, without a copy of what is there. `sort` and `toSorted` take numbers, texts and several of them in a row, `toSpliced`, `forEach`, `findLast` and `reduceRight` work, a method takes a function by its name (`rows.map(line)`, `list.filter(Boolean)`), a `reduce` may fill the object it began with, `[a, b] = [b, a]`, `for (const key in object)`, `Object.assign({}, a, b)` and `new Array(3).fill(0)` compile, and so do `Array.from`, `Object.groupBy`, `structuredClone`, `key in object`, `Math.max(...sizes)`, `JSON.stringify(value, null, 2)`, `atob`, `btoa`, `encodeURI`, `decodeURI`, `decodeURIComponent`, `String.fromCharCode`, `charCodeAt`, `codePointAt` and `crypto.randomUUID()`. So do functions in an object at the top of a file, called as `users.find(id)`, classes whose methods only read what the constructor set, your own classes of errors with `throw new NotFound(id)` and `e instanceof NotFound`, `RangeError` and the other errors of JavaScript, `e instanceof Error`, enums whose values stand in the code, functions with a rest parameter and calls that spread into them, tags of your own, `process.env.NAME`, `list.with()`, `n.toString(16)`, SHA-256 and SHA-512 of texts by `createHash` and `createHmac`, and dates: `Date.UTC()`, and a `const` with a date that you ask for `getTime()` or its parts in UTC, or compare. The answers are the same as in JavaScript. A change of an array or an object that something else has too still stops the build, with the place and what to write instead.
  
  On Duoryn and Rust a `sort` may take its items apart: `Object.entries(sums).sort(([, a], [, b]) => b - a)`.
  
  For Rust code that matches on `fyrqo::Error`: it has a new case, `Error::Own`, for an error of a class of the app.
- 55f2ba0: Changes (Servers): on Bun, Node and Deno, a server with more than one worker answers a route that calculates for long in processes beside the workers (threads on Deno), so that the other requests no longer wait for it. The server finds such routes itself, starts these processes when they are needed and ends them after five minutes without work. Behind a server in Duoryn the same holds for the routes that stay JavaScript, and beside a Rust server for these and for single functions. `server.aside: false` turns it off (RFC 0052).
- 55f2ba0: A package with a Duoryn form of its object can say which methods the form has: `calls` in `fyrqo.native` of its `package.json`, beside `asks`. A route that uses any other method stays JavaScript, and the build names it. Without `calls` the form is asked for every method, as before.
- 55f2ba0: `rust.cacheBytes`: the folder that all Rust builds on a machine share, `~/.cache/fyrqo/cargo-target`, stays below a size, 10 GiB by default (RFC 0053). After a build that finds it larger, what no build has used for the longest time is removed. It had no limit before, and grew with each app and each version of a crate. A `rust.targetDir` of your own is left alone unless you set the size too; `0` removes nothing.

### Patch Changes

- 55f2ba0: Changes (Languages): on Duoryn, an object whose fields may be left out can be spread over another one: a change over a row, `{ ...row, ...patch }` with a `Partial<Row>`, or options over their defaults, `{ limit: 10, sort: 'id', ...options }`. Such an object can be filled step by step, `if (name) patch.name = name`, and `Object.keys()`, `Object.entries()`, `Object.values()` and `in` tell which fields are there. The answer has its fields in the same order as on Bun. A constant whose fields stand in another order than in its type, `const LABELS: Record<State, string> = { open: 'Open', closed: 'Closed' }`, compiles too. Endpoints with either were answered by JavaScript before.
  
  On Duoryn, a list has `with()`, and the names of a body's fields may be listed when it has more of them than its type.
- 55f2ba0: `fyrqo dev`: a file saved without a change is not built again, and open pages do not ask for themselves again. The system can also report one save twice, which updated a page twice.
- 55f2ba0: Changes (Servers): a full server on Bun, Node or Deno, whose pages wait for data and then compute, no longer lets too many of them in at once. A moment in which all of them waited looked like an idle server. Beside sixty visitors of such a page, the slowest tenth of the health checks took more than a second, and now takes a tenth of one.
  <!-- docs: none, the guide already says that health checks answer at once -->
- 55f2ba0: Changes (Languages): on Duoryn, the two sides of a choice need no type in common where only their JSON is shown: `json(found ? [found] : [])`, `json(ok ? { user } : { error, details })`. Such an endpoint was answered by JavaScript before. A class of errors may have optional fields (`readonly row?: Row`).
  
  On Duoryn, a list of texts and numbers has the methods of every other list: `[row.id, row.name, row.price ?? ''].join(',')` for a line of a CSV file.
- 55f2ba0: Changes (Rust): a route that waits for data and then computes for long counts as one that computes for long. Its quick pieces of work hid the long one, so it stayed on the threads of the short requests. With 200 visitors on such a page a health check waited up to a second, and now 99 of 100 take 3 ms at the most. Such routes, and all that compute for long, may now use the whole part of the processors that `server.reserve` leaves. It was rounded down to whole processors: 3 of 3.6, and 1 of 1.8 on a machine with two.
  <!-- docs: none, the guide says already that long calculations hold up nobody -->
- 55f2ba0: Changes (Pages): in an app with the client router, the small inline script that starts islands has another short name in it: `<script type="module"…requestIdleCallback…</script>`. It does the same. A policy that Fyrqo writes has its new hash.
  
  **What to do:** when you list that hash in a policy of your own, take the new one from `dist/security/scripts.json` (the reason there is `loader`).
- 55f2ba0: Changes (Languages): on Duoryn and Rust, the direction of a `sort` may be known only when the request comes: `(a, b) => (a.price - b.price) * (down ? -1 : 1)`, `(a.price - b.price) * way` or `down ? b.price - a.price : a.price - b.price`. On Duoryn, the field may be as well: `a[key] < b[key] ? -1 : 1` where `key` is `'name' | 'city'`. Such code was answered by JavaScript before.
- 55f2ba0: Changes (Languages): on Duoryn, an endpoint can answer with a tree, whose objects hold others of their own type: `interface Comment { id: number; replies: Comment[] }`. Such an endpoint was answered by JavaScript before. An app in which one type of tree was given where another was wanted stopped the whole Duoryn build with `Maximum call stack size exceeded`; that endpoint stays JavaScript now.

## 0.38.0

### Minor Changes

- 449ccbe: Changes (Languages): in Duoryn, code may change what is inside of an object that it made or received, as in `order.address.city = city`, `grid[y][x] += 1`, `for (const line of order.lines) line.total = line.price * line.count`, `const row = rows[i]; row.count += 1` and `const group = groups.get(kind)`. Such routes no longer wait for the JavaScript.
- 449ccbe: Changes (Languages): pages whose components are values run in the program of a Duoryn server, as in `const Icon = icons[name]`, `<props.icon />` or a component inside of another one. So do those that ask whether an element is there, as in `props.icon ?? <Star />`. Grouping rows with a `Map`, as in `const list = groups.get(kind) ?? []; list.push(row); groups.set(kind, list)`, a `case` that goes on with the next one, and `[...Array(3).keys()]` have a form in Duoryn too.
- 449ccbe: Changes (Languages): in an app with a Duoryn server, the program gives out the fresh copies of pages and `GET` endpoints with `revalidate`. The JavaScript makes them as before, and before `revalidatePath()` or `revalidateTag()` returns, the program has lost them too. Of such a route only the guards and hooks in front of it need a form in Duoryn. Until now the JavaScript answered every request for these routes.
- 449ccbe: Changes (Languages): in Duoryn, the program draws the pages of errors itself: your `+404.tsx` and `+error.tsx` in their layouts, when a page throws `notFound()` or `error(403, '…')`, and for an address without a route. Until now the page ran in the program, and then again in the JavaScript, which made the error page. A page that sends a visitor away with `redirect()` beside a layout with a loader no longer needs the JavaScript either. An app without error pages gets the plain one, and a request that asks for no HTML gets JSON. The JavaScript still answers an error without a status, whose stack goes to the log, and draws an error page that is an island, which the build names.
- 449ccbe: Changes (Languages): more everyday TypeScript has a form in Duoryn, so its routes no longer wait for the JavaScript: `console.log()` and its like, `sort()` by texts with `<` and `>`, `toSorted()`, `findLast()`, `reduceRight()`, `Object.assign({}, a, b)`, `[a, b] = [b, a]`, `rows.forEach(check)`, `splice()`, `pop()` and `shift()`, `finally`, `{ ...(has && { a }) }`, `const { id, ...rest } = row`, `reduce()` that fills an object, `for (const key in table)`, `structuredClone()`, `new Array(3).fill(0)`, `JSON.parse()` with its type, `JSON.stringify(value, null, 2)`, `atob()`, `btoa()`, `decodeURIComponent()`, `charCodeAt()` and `codePointAt()`. Dates have their parts in the time zone of the server, and may be changed with `setDate()` and the like. The guide says what still stays JavaScript.
- 449ccbe: Changes (Languages): in Duoryn, the headers of an answer may change after it is made: `const res = json(rows)`, then `res.headers.set('x-total', total)`, `append()` and `delete()`. A function may do that for its callers, as in `return withCors(json(rows))`. `res.status` and `res.ok` have a form, and so has `Response.json(rows, { headers })` with a `new Headers()`. Such routes no longer wait for the JavaScript.
- 449ccbe: Changes (Languages): in Duoryn, your functions may take a part of the context: `bearer(ctx.request)`, `basketOf(ctx.cookies)`, `userOf(ctx.session)`. `ctx.request.headers` and `ctx.params` may stand in a variable and go to a function, and `Object.fromEntries(headers.entries())`, `new Map(other.entries())` and `new Set(other.values())` have a form. Such routes no longer wait for the JavaScript.
- 449ccbe: Changes (Languages): in Duoryn, functions may stand in an object, as in `const users = { find(id: number) { … }, count: () => rows.length }`: `users.find(id)`, `ids.map(users.find)`, `this.all()` in a method, an object in an object, one from another file, and one that a function makes, `makeRepo(rows)`. Such routes no longer wait for the JavaScript. An object that the code changes while the server runs stays JavaScript.
- 449ccbe: Changes (Servers): a server in Duoryn that answers every route itself starts one process with the app's JavaScript, not one for each processor. On a machine with 16 threads a small server takes about 60 MB, where it took 375. `server.workers` with a number holds as before.
- 449ccbe: Changes (Languages): in Duoryn, the program answers a browser that opens an endpoint itself, such as a feed or an export, in an app with pages. The JavaScript did, because it draws the page of an error; now it is asked only when there is an error, and for an endpoint that changes something. Addresses without a route in an app with `i18n` get their page from the program too, in the language of the reader.
- 449ccbe: Changes (Languages): in Duoryn, an app may use classes of its own: `const orders = new Orders(rows)`, `orders.total`, `orders.find(id)`, `Orders.of(name)`. Constructors, fields, `#private` fields and methods, getters, `static` and `async` methods have a form, also from another file and for a constant that all requests share. A class that `extends` another one, has type parameters, or has a method that sets a field of `this` stays JavaScript, and so does code that takes such an object as a whole, as in `json(orders)`. `throw new RangeError('…')`, `TypeError` and the others of JavaScript have a form too, with `error instanceof RangeError`. Such routes no longer wait for the JavaScript.
- 449ccbe: Changes (Languages): in Duoryn, an app may throw errors of its own classes and tell them apart: `class NotFound extends AppError`, `throw new NotFound(id)`, `if (e instanceof AppError) return error(e.status, e.message)`, and `e instanceof HttpError` for what `error()` throws. `e.name` is that of the class, and `TimeoutError` or `TypeError` for a call that fails, as on Bun. An error may be kept in a variable, made by a function, and handed to one, as in `catch (e) { return answered(e) }`. A `loader` may `return` inside of `try`, `catch` and loops. `import * as prices from './prices'` works where the code reads its names, `prices.total(rows)`. An `enum` has a form as well, and so has `Promise.resolve()` without a value. Such routes no longer wait for the JavaScript.
- 449ccbe: Changes (Languages): in Duoryn, the program answers for a page that only the browser draws (`ssr = false`): it runs the `loader` and sends its data with your `+loading` page. It also draws the page behind the action of such a page, and of a page that is an island itself. A `loader` may answer in the place of its page: `return redirect('/login')`, `return notFound()` and `return error(403)` in one no longer keep the page in the JavaScript.
- 449ccbe: Signing in and out runs in the Duoryn program. `ctx.session.set()`, `delete()`, `regenerate()` and `destroy()` have a form in endpoints, page actions, loaders, `before` hooks and the functions that they call. The program also renews the cookie of a session that is in use, which the JavaScript did before. The cookies are the same on every runtime.
- 449ccbe: Changes (Languages): in Duoryn, a call to another server may have a time limit of its own, `fetch(url, { signal: AbortSignal.timeout(2000) })`, also each one in a `Promise.all()`. A hash may stand in a variable: `const hash = createHash('sha256')`, `hash.update(text)`, `hash.digest('hex')`. Such routes no longer wait for the JavaScript.
- 449ccbe: Changes (Languages): in Duoryn, code may use more of the web platform: `new URL()`, `URL.canParse()` and `new URLSearchParams()` with changes to them, `new Headers()` for an answer, `TextEncoder`, `TextDecoder`, `Uint8Array`, `crypto.subtle.digest()`, HMAC keys, `crypto.getRandomValues()`, and `createHash()`, `createHmac()`, `randomBytes()` and `timingSafeEqual()` of `node:crypto`. Also `Object.groupBy()`, `Map.groupBy()`, `delete table[key]`, rest parameters, groups with names in regular expressions, `encodeURI()`, `String.fromCharCode()`, and functions that fill a list or an object around them. Such routes no longer wait for the JavaScript.

### Patch Changes

- 449ccbe: A handler of `route()` without `async` may return answers of several shapes, such as `ok ? json({ id }) : json('none', { status: 404 })`. TypeScript accepted that only from an `async` handler.
- 449ccbe: `ctx.audit()` runs in the program of a server in Duoryn, where it kept its route in JavaScript before. The line in the log is the same. With `audit` in `src/hooks.ts`, or with `telemetry()`, the JavaScript still answers such routes.
- 449ccbe: Changes (Servers): a server in Duoryn keeps its small files in the system's folder for temporary files as new as they are in use. Most Linux systems delete what nobody has touched there for 10 days, and a program that had to start again after that left all routes of an app with `init` to the JavaScript.
- 449ccbe: A page action in the Duoryn program that redirects a form to another site, as to a payment page, works with the client router. The router got a redirect that its `fetch` could not follow.
- 449ccbe: A page and an endpoint at one address (`+page.tsx` beside `+server.ts`) run in the program of a server in Duoryn, where both stayed JavaScript before. The method and `Accept` decide who answers, as on the other runtimes. When one of the two has no Duoryn form, only that one stays.
  
  Fixes for a server in Duoryn: a redirect that an endpoint throws no longer gets the `cache` of its route, and a query without a required `search` value is refused also by a route whose code never reads `search`.
- 449ccbe: `paginate()` runs in the program of a server in Duoryn, with the same `Link` header to the next page. Where code has no form there, the build now names it, as in "`ctx.audit(…)` has no Duoryn form yet".
- 449ccbe: A route with `idempotent` runs in the program of a server in Duoryn. Only a request that names an `Idempotency-Key` goes to the JavaScript, which keeps the answers for a repeat. Before, the whole route stayed JavaScript.
- 449ccbe: On Duoryn, a route file may hand on what another file has: `export { list as GET } from '../features/orders.ts'`, `export { load as loader } from …` and `export { AccountPage as default } from …`. And a function that gets `ctx` may read the body of the request, as in `const order = await orderOf(ctx)`, when a request reads it once. Such routes were answered by the JavaScript.
- 449ccbe: Changes (Servers): where an app compresses its answers, the JSON of an error under 512 bytes is sent as it is on Bun, Node and Deno, as every other small answer. It had a `content-encoding`, and took more room than the text itself.
- 449ccbe: On Duoryn, a handler of `route()` or `implement()` may take its checked input in any of the usual ways: as `{ body: { title } }`, or under one name as in `(ctx, input) => json(input.body)`. Such routes were answered by the JavaScript. A route with an `OPTIONS` method of its own no longer keeps its other methods in JavaScript.

## 0.37.0

### Minor Changes

- 59fc573: Changes (Languages): an assignment may give a value in code that compiles to Rust and Duoryn, as in `while ((row = next()) !== null)`, `const id = last++` and `return (seed = step(seed))`. Nothing beside it in the expression may read the variable.
  
  Changes (Languages): a function inside another one compiles to Rust, and on Duoryn it may change a variable around it: `const add = (n: number) => { total += n }`. Its code is written where it is called.
- 59fc573: Changes (Servers): `bindings: { DB: './src/db.ts' }` in the config puts an object of a package or of the app into `ctx.platform.env` on every host, typed by `fyrqo sync`. Loaders, endpoints, hooks and jobs get it.
  
  A package can bring such an object in Duoryn as well (`fyrqo.native` in its `package.json`). A server in Duoryn then calls it itself, and the routes that use it no longer go to the JavaScript.
- 59fc573: Changes (Languages): `await Promise.all([…])` compiles to Duoryn. Calls of `fetch()` that stand in the list go out at the same time, and functions of the app that only calculate run one after the other, also with `Promise.all(rows.map((row) => load(row)))`. Two functions that each ask another server stay JavaScript, which does that at once.
- 59fc573: Changes (Languages): endpoints that work with texts and also change something compile to Duoryn: `const short = title.slice(0, 80)`, then a `POST` to another server, a `.duo` function that writes, or `DB.collection('notes').put(id, { short })`. What may need the JavaScript, such as a text cut through an emoji, only has to come before the change. An answer whose status is one of two written numbers, `{ status: gone ? 204 : 404 }`, may come after it.
- 59fc573: Changes (Languages): a hook that sets a cookie runs in the Duoryn program, and no longer keeps all routes of the app in JavaScript. A route that reads this cookie again stays JavaScript alone.
- 59fc573: Changes (Build): `fyrqo dev` runs your app on the runtime that it is built for, from `backend.runtime` or `fyrqo dev --runtime duoryn` and `--runtime rust`. After a save the JavaScript answers at once, and the compiled server from when it is ready until the next save. The header `x-fyrqo-runtime` says who has answered. An app whose config says `runtime: 'rust'` now compiles the Rust server during development too: `fyrqo dev --runtime ts` stays with Bun alone.
- 59fc573: Changes (Languages): forms compile to Duoryn. An endpoint may read `await request.formData()` with `get`, `getAll` and `has`, and the program runs the `action` of a page. It answers a `redirect()` by itself, and draws the page with the `form` that the action returned. Where the JavaScript has to draw the page, it gets what the action came to when that has changed something, so nothing is done twice. A page that names `props.form?.name` runs in the program, where only `{ form }` did. A form with a file, and an action made with `route()` or `implement()`, are answered by the JavaScript as before.
- 59fc573: Changes (Languages): in a server in Duoryn, a function of the app may take `ctx`: `const user = await currentUser(ctx)`, from any file, called by endpoints, loaders, guards, `before` hooks and other functions. The headers and cookies that it sets, and that it read a cookie, count for the answer. A function may also throw `redirect()`. Both kept a route in JavaScript before.
- 59fc573: Changes (Languages): endpoints with hooks of their own, `route({ before, after })`, compile to Duoryn. The hooks run in the program, in the order that they have in JavaScript, and get the checked input.
- 59fc573: Changes (Languages): pages with an `<Image>` run in the Duoryn program, with the same HTML as on the other runtimes: formats and widths of imported files, `images.public`, loaders, and the one image of a page that loads first.
- 59fc573: Changes (Languages): in the Duoryn program an island may have a child that is there only sometimes, such as `<Fold>{open && <b>…</b>}</Fold>`, a choice with `null`, or the rows of a list that may be empty.
- 59fc573: Changes (Languages): functions that give what another server sent, or an object of `bindings`, compile to Duoryn with all of it. `json(await userOf(id))` sends the fields that the type of the object does not name too, also inside of another object, in a list, with `?? null` and from `Promise.all(ids.map(userOf))`. The same holds for such objects after `filter()`, `sort()` and `slice()`, after `user.name = …`, in `{ ...user, seen: true }`, and for one that a page gives to an island. Such routes went to the JavaScript before.
  
  A function may also hand on the promise without `async` and `await`: `(id) => DB.collection('users').get(id)`, `return answer.json()`.
- 59fc573: Changes (Languages): `logs()` and `requestId()` no longer send all routes of an app with a Duoryn server to the JavaScript. The program writes the line of each request that it answers, with the same fields, and gives the answer, `ctx.requestId` and the log one id.
  
  `metrics()` neither: the program counts what it answers, and a scrape of the server has the counts of both. With `telemetry()` it also makes the span of each answer, with the same attributes and the caller's `traceparent`, and the server that starts it sends them. `profile.slow` writes its line there as well.
  
  On the Rust server a span has the user agent also when that has letters outside of ASCII, and the path of a log line ends without a `?` that has nothing behind it, as in TypeScript.
  
  A slow reader of the log no longer lets the memory of a server in Duoryn grow without end, and its last lines arrive when it stops.
  
  In a server in Duoryn the text of an error stays one line of the log: a line break in it is written as `\n`.
- 59fc573: Changes (Languages): `Math.hypot()` compiles to Rust and to Duoryn.
- 59fc573: Changes (Languages): a list or a choice of objects that have the same fields in another order compiles to Duoryn, such as `[first, ...others.map((one) => ({ ...one, parts: [] }))] as const`.
- 59fc573: Changes (Languages): pages with a `+loading` page, `<Suspense>` or `<ErrorBoundary>` compile to Duoryn. One with a component that waits in there stays JavaScript, as visitors see something else meanwhile.
- 59fc573: Changes (Pages): a `+loading` page takes the place of the page on screen after 500 ms, and no longer after the 120 ms of `navigation.showAfter`. On a usual connection it was there for a moment only, which looked like a flicker. The new option `navigation.loadingAfter` sets the time.
- 59fc573: Changes (Languages): an app with reader preferences (`preference()`) has its pages in the Duoryn program. The program reads the cookie, writes the attributes of `<html>`, and knows the value in components and islands.
- 59fc573: Changes (Languages): in a server in Duoryn, endpoints and pages call `.duo` functions that take or give records, enums, `Option` and nothing at all in the program itself. Before, only functions with numbers, texts, flags and lists of them ran there, and any other kept its route in JavaScript. A page's `loader` may also hand on the promise of another function: `loader = async () => bill(id)`. An `Int` that is too large for a number of JavaScript is an error there as on the other runtimes, and was rounded.
- 59fc573: Changes (Languages): pages and endpoints with a `search` schema compile to Duoryn, with `ctx.search` and `props.search`. The program checks the query itself. One that does not fit goes to the JavaScript, for the defaults or the 400.
- 59fc573: Changes (Languages): an app with `app.trailingSlash` has its routes and its prerendered pages in the Duoryn program. Until now the option, whichever value it had, left all routes to the JavaScript. The same holds for `app.cdn`.
- 59fc573: Changes (Languages): a server in Duoryn runs one process for each processor, and at least 8, in place of 8 for each. On a machine with 16 threads it gives more than twice as many small answers, the slowest 1% take a fifth of the time, and it needs less memory. `duoryn.workers` still sets another number.

### Patch Changes

- 59fc573: Fixed: behind a proxy that takes HTTPS, code that runs in Duoryn read the address of the proxy's own request.
  `ctx.url.origin`, `protocol`, `host`, `port` and `href` said `http:` and the inner host, where the JavaScript said what
  `server.trustProxy`, `server.forwardedHeaders` and `server.forwardedHost` allow the proxy to name. So did the canonical and
  `hreflang` links of a page without `i18n.site`. All of them follow the proxy now, as on the other runtimes. Where each language has a domain of its own and `server.trustProxy` is set, a page with a link
  to another language stays JavaScript.
  
  Fixed: a server with `telemetry()` no longer ends when its counts can't be read. It says so once, and the spans still go out.
- 59fc573: Changes (Languages): in an app with a Duoryn server, the default of an element that is not given is shown: `{props.icon ?? <Star />}` and `({ icon = <Star /> }) => …` left its place empty. An element that is looked up in a list, a table or a `Map`, as in `{icons[name]}`, no longer stops the build.
- 59fc573: Changes (Languages): `parseInt(text, base)` and `number.toString(base)` compile to Duoryn. A number that is too large to be exact, and the digits behind the point in another base, are up to the JavaScript. `Error('…')` without `new` compiles to Rust and Duoryn.
- 59fc573: `ctx.path` has a form in Duoryn. A hook that reads it no longer keeps all routes of the app in JavaScript.
- 59fc573: Changes (Servers): on a full machine, a server in Duoryn refused quick requests at once with a 503 while many others waited for the JavaScript. The limit of `server.queue` now counts only the requests that wait for their turn, so these wait for a moment and are answered.
- 59fc573: Changes (Languages): Duoryn answers with all fields of an object, in their order, also when a function passes it on under a type with fewer fields or another order. The JSON of such an object left those fields out before.
- 59fc573: A hook written in place in `route({ before: [signedIn, (ctx, { params }) => …] })` has its types also behind one that is written elsewhere. TypeScript said before that its parameters are `any`.
- 59fc573: Two faults with objects and packages in compiled servers:
  
  - Rust: code that stays JavaScript may wait inside of a chain, `(await users.get(id))?.name`. The build stopped with "`await` can only be used inside an `async` function".
  - Duoryn: a method of a package's object may be called `put`, `all`, `run` or `head`. What it gives was taken for a result of Cloudflare's R2 and D1, so a route that read a field of it stayed JavaScript.
- 59fc573: `fyrqo build --runtime duoryn` stopped at an app with `ctx.defer()` whose work sets a value of the request, such as `ctx.locals.done = true`. That route now stays JavaScript, as the build says, and the others compile.

## 0.36.0

### Minor Changes

- dff7d2d: Changes (Languages): a callback that compiles to Duoryn may have a `return` in a `switch` and in an `if` without `else`, as in `items.map((item) => { if (!item.open) return null; … })`. Before, such a callback kept its route in the JavaScript.
- dff7d2d: Changes (Languages): An app with `i18n` runs in a server in Duoryn. The program finds the language of each request, and answers pages, endpoints, links, redirects and prerendered files in it. Until now the option `i18n` left all routes to the JavaScript. A visitor who is sent to the page in their language, and one of a page that is not published in it, still get the answer from the JavaScript.
  
  Changes (Servers): On Duoryn, an endpoint may end with a choice between an answer and a redirect, `return found ? json(found) : redirect('/search')`, and a loader or a `before` hook with one that has an error, `return user ? { user } : error(401)`. Each may also be the only expression of the function.
  
  Changes (Build): A build for Duoryn says when the program is too large for the portable edition of the compiler, and that the edition for Linux takes it.
- dff7d2d: Changes (Languages): `Math.sin()`, `cos`, `tan`, `asin`, `acos`, `atan`, `atan2`, `exp`, `log`, `log2` and `log10` compile to Rust and to Duoryn. The rest of `Math` compiles to Rust too, all but `random()`, as the guide said already. The last digit may be another one than in JavaScript, as it is between Bun and Node.
- dff7d2d: Changes (Servers): Rate limits run in a server in Duoryn: `rateLimit()` by path, and `rateLimit` of routes, methods and layouts. The program counts once for all its processes and for the JavaScript beside it. Until now such a route was answered by the JavaScript. A limit by the session, a store of your own in `ctx.kv` and an app with `api.version` still leave the counting to the JavaScript.
- dff7d2d: Changes (Languages): `await request.json()` and `await request.text()` in an endpoint compile to Duoryn. The type may stand on the names that are taken out, as in `const { name }: Order = await request.json()`, and in the middle of an expression. The same holds for the JSON of other servers.
- dff7d2d: Changes (Rust): `Response.json(data, init)` of the web standard compiles to Rust and to Duoryn, beside `json()` of Fyrqo. Its type is `application/json`, as on Node and Deno. Bun writes `application/json;charset=utf-8`.
- dff7d2d: `fyrqo dev` says what of your app would stay JavaScript on a server in Duoryn or Rust, whatever it runs on: how much when it starts, and after a save what is new, with the place and the reason. The check runs in a process of its own after the page is updated. `fyrqo check --targets` lists everything, `--json` for tools, and `dev.targets` chooses the targets (`[]` checks none).
- dff7d2d: Changes (Servers): A route with a `timeout` rule runs in a server in Duoryn when it waits for nothing. Until now each one was answered by the JavaScript. A route that calls another server or a `.duo` function stays there, as only a route that waits can be late.
- dff7d2d: Changes (Languages): much more TypeScript compiles to Duoryn, in endpoints, pages, hooks and the functions that they call:
  
  - Lists, objects, maps and sets that a function builds up in place. Tuples, objects used as tables, unions of objects, unions of texts and numbers, and values that may be `null` as well as `undefined`.
  - Functions as values, functions in others that call themselves, and type parameters.
  - Bit operators, `BigInt`, dates in UTC, regular expressions, and the formats of `Intl` and `fyrqo/fmt` in every language.
  - `value as Type` and `value!`, which the program checks.
  - `problem()`, a status that is worked out, functions that give an answer, and the `url` of a request in the hands of functions and components.
  - Stores with `scope: 'browser'`, data for custom elements, a `<For>` with a `key`, and values that come from a package.
  
  Changes (Servers): code without a Duoryn form that stands on one side of a test, as in `{open && <Code />}`, no longer keeps a route in the JavaScript. The program answers the route, and only a request that gets to such code goes to the JavaScript. The build lists these places.
  
  Changes (Rust): a component sees that it was given a function for the browser. `props.onClear && <button onClick={props.onClear}>` drew no button on a Rust server. The bit operators, `text.replace('a', 'b')`, `Object.fromEntries()`, `Object.hasOwn()`, `Object.freeze()`, `Number.isSafeInteger()`, `Number.isFinite()` and `Number.isNaN()` compile to Rust now.

### Patch Changes

- dff7d2d: Changes (Pages): a link that is under the mouse when a page appears is loaded ahead. The focus that the new page got cancelled it. <!-- docs: none, a repair -->
- dff7d2d: Changes (Build): the parser is `oxc-parser` 0.165.1, the newest one.
- dff7d2d: Changes (Pages): Back and Forward open a page exactly where it was left, also without a view transition (`navigation.viewTransition: false`, or a visitor who asks for less motion). Custom elements that draw themselves a moment after they are on the page pushed it down. <!-- docs: none, a repair -->

## 0.35.0

### Minor Changes

- 390d0a3: Changes (Servers): a server in Duoryn follows `etag()`, `compression()`, `profile()` and `api.version` itself, and `server.fetch` keeps no route from it. An app with one of them had all of its routes answered by the JavaScript. The options that only the JavaScript can follow still do that: `encodings`, a `dynamic` level and some patterns for `types` of the compression, and `profile({ slow })`. The program also sends the app's files with `compression()` on: the process beside it compresses a file once, and from then on the program sends the copy itself. Prerendered pages and endpoints are files for the program too, unless the app has `i18n`. `api.validateResponses` is checked by the program, with the same answer and the same line in the log. `security`, `deprecated` and `sunset` of `route()` keep no endpoint from it either, and `rateLimit` keeps only the routes that it counts.
  
  Changes (Languages): more code compiles to Duoryn: public variables (`import.meta.env.FYRQO_PUBLIC_…`), `process.env` and `ctx.locale`, `<style>` and `<script type="application/ld+json">` with a text that is worked out, and lists that grow in a loop with `push()` and `unshift()`. Pages with custom elements are compiled too. The build names the first reason why a route stays JavaScript, with its file and line, where it named only the function in between.
  
  Changes (Servers): `compression()` on Bun, Node and Deno keeps the compressed copy of each file, also of those in `public/` and of prerendered pages, as the Rust server does. It compressed them anew for each visitor. A file that is replaced while the server runs gets a new copy.
- 390d0a3: Changes (Requests): `handle` in `src/hooks.ts` compiles to Duoryn. It may keep values from before `await resolve(ctx)` for the lines after it, answer itself, and change the headers of the answer.
  
  Changes (Languages): hooks in a server in Duoryn may write `ctx.locals.name = value`, and its endpoints, pages and hooks may use `Date.now()` and `performance.now()`.
  
  Changes (API): schemas with `pattern` and `format`, such as `s.string().email()`, are checked by a server in Duoryn itself. A build for Duoryn stopped at them, and at a schema for a file. A route whose pattern looks ahead or behind, or whose schema has a file, stays JavaScript.
  
  Changes (Requests): the `guard`, `before` and `after` of layouts, pages and endpoints compile to Duoryn. Such routes were answered by the JavaScript. A visitor whom a guard refuses still gets the answer from there. A hook may also return `{ locals: { ...(user ? { user } : {}) } }`.
- 390d0a3: Changes (Languages): `fyrqo build --runtime duoryn` compiles pages to Duoryn too, and the program answers them without Bun. The HTML is the same as from the other runtimes, to the byte.
  
  - A page is compiled with its layouts, `loader`, `head` and components. The build names each page that stays JavaScript, with the line and the reason: `<Suspense>` and spread attributes have no Duoryn form yet.
  - An [island](https://www.fyrqo.com/docs/islands) in such a page, with its children, is drawn with the first values of its signals and computed values, and starts in the browser as before. A page may be an island itself. `signal.peek()` of an island also compiles to Rust now.
  - Pages and endpoints may name parts of the request, as in `const { id } = ctx.params` or `({ url: { searchParams } })`, and may use `url.search`, the other parts of the address such as `url.href` and `url.origin`, and `encodeURIComponent()`. These sent an endpoint to the JavaScript before.
  - An answer whose header was made from a cookie says `private`, as on the other runtimes.
  - `security.report`, which the preset `strict` of `securityHeaders()` turns on, no longer sends all routes of an app to the JavaScript. Pages with a script of their own, and those that set a header the report compares, still go there.
  
  Changes (Requests): `before` and `after` in `src/hooks.ts` compile to Duoryn as well, with `ctx.locals`, `ctx.requestId`, `ctx.route.id` and the headers of the answer. An app with such hooks had all of its routes answered by the JavaScript, and so had one with `init`: that still runs in the JavaScript, and the program waits for it. `codecs` keeps all routes there.
  
  Changes (Servers): route rules with `headers`, `cors`, `bodyLimit` or `cache` hold in a server in Duoryn too, at every level. A header rule for some paths, or `cors()`, had all routes of the app answered by the JavaScript.
  
  Changes (API): an endpoint in Duoryn may be the implementation of a contract (`implement()`), and may send back its whole checked body, parameters or query, as in `json(body)`. Where a visitor sends fields that the schema does not name, the JavaScript answers, so that they are shown as on the other runtimes.
  
  Changes (Languages): endpoints and loaders with `fetch()` and `ctx.platform.env` compile to Duoryn. The program makes these calls itself, with the rules of `server.fetch`, and a call that waits holds up no other request. JSON that gets a type (`const user: User = await answer.json()`) is checked, and JSON without one can be passed on. An endpoint may also answer with a list of values of different kinds, as in `json([1, 'a', null])`.
  
  Changes (Servers): a server in Duoryn keeps the app's small files in memory: up to 64 KB each, in a sixty-fourth of the memory at most. It still looks at the file on the disk for each request.
- 390d0a3: Changes (State): a server in Duoryn reads sessions itself: `ctx.session.get()`, `has()`, `isNew`, `id` and `authAge()` in guards, hooks, loaders and endpoints. An app with `sessions()` had all of its routes answered by the JavaScript. What changes a session still is, and so is an app whose sessions have a `store`.

### Patch Changes

- cf48e0c: Changes (Requests): a request with a body costs the JavaScript server less before the app has it: whether its type is one that a form of another site can send is one look at the text, and the clear errors for a body that cannot be read are put on the request in one step. On Bun, a small order that a schema checks gives 6% more requests per second.
- cf48e0c: Changes (Pages): a page whose `head` is a function is rendered faster on the JavaScript servers. For each `head`, also that of a layout, the server made a copy of the context, and for that it parsed the address, read the cookies and made an ID for the request, although nobody had asked for them. A small page with a title from its data now gives 15% more requests per second on Bun, 9% on Node and 5% on Deno.
  
  Changes (Pages): a page whose title comes from a function no longer says `private, no-cache` to visitors with a cookie when nothing of it reads one. Its `cache-control` is `no-cache`, as on a page without such a function. It is still private when the function, a loader or the page reads a cookie or the session.

## 0.34.0

### Minor Changes

- 0aa7fc4: Changes (Servers): on a Rust server, long calculations hold up no other request. A route that usually computes for more than a millisecond leaves the threads that answer the others, and only as many run at once as the server has processors for, one of each route always. Before, as many of them as there are worker threads stopped every other answer until one had ended.
- 0aa7fc4: Changes (Servers): a server at its limit lets new requests wait and leaves what runs alone, on Bun, Node, Deno, Rust and Duoryn. No thread sleeps for `server.reserve` any more.
  
  - `server.reserve` watches the memory too, and the whole machine: what other programs use counts, and in a container its own limits. The server keeps at least half of its part of the processors beside other programs.
  - A request waits for `server.queueTime` at most (new, 5000 milliseconds), then it gets the `503` with `Retry-After`.
  - Without your own `server.queue`, as many wait as have their turn in that time. With 3,000 visitors at once the Rust server refused most requests before, and answers all of them now.
  - A server in Duoryn had a lower priority in place of the reserve. Now it keeps `server.reserve` like the others, and its requests that wait hold no worker.
  - On a server in Duoryn, long calculations leave short requests at least half of the processors: they wait in a queue of their own, and as many run at once as there is room for. A server on four processors gave 109,000 small answers a second beside 64 connections that ask for calculations all the time. With `reserve: 0` it gave 489.
  - A server in Duoryn answers its compiled routes itself also in an app with `health()`, or with `server.queue`, `server.reserveInterval` or `server.retryAfter` in the config. All routes went to the JavaScript before.
  
  Changes (Pages): the loader in the page, `<script…>`, has other short names for its variables. It does the same and is as large as before.
  
  **What to do:** nothing in most apps. If your server runs on a machine whose memory is more than 90% in use all the time, set a smaller `server.reserve`, or start it with `--usage=95%`. `--usage=full` turns the limit off.

### Patch Changes

- 0aa7fc4: Changes (Build): when a font of `og.fonts` names a file that the installed package does not have, the build says so, with the package's version and the file it has instead. It said that the package was not installed. This happens with version 6 of `@fontsource/inter`, which has WOFF2 files alone.
- 0aa7fc4: Changes (Servers): new visitors no longer wait for seconds on a busy Node server. Node takes one new connection from a socket in a turn of its event loop, so on Linux each process has several sockets for its port now (Node 23.1 and later).
  
  - With 3,000 visitors at once on four processors, the slowest 1% of the requests took 0.4 seconds. They took 3 seconds before, with the same number of requests per second.
  - The port must be free at the start, also when another server of the same user would share it.

## 0.33.1

### Patch Changes

- 456b1fe: Changes (State): a component keeps its state for as long as it is shown. One that returned a fragment, a `<Show>` or a condition was made again when something in it changed, if it stood in a condition, in `.map()`, in the children of another component or in a function of `<Show>`. Its signals began anew, so a dialog that opened was gone at once. Now it is made once, wherever it stands and whatever it returns.
  
  Changes (Pages): an app with islands loads other `client code` for it, `at most 0.2 KB more` with Brotli.

## 0.33.0

### Minor Changes

- cf8f9f2: One app can be built in several forms: `forms: { web: {}, desktop: { adapter: tauri() }, extension: { adapter: extension({ … }) } }`, in a named app or at the root of the config. Each form has the app's options with its own over them, and is a named app called `<app>-<form>`: `fyrqo build store` builds all of them, `fyrqo build store-desktop` one. They share the source, the translations and the types. `import.meta.env.FORM` tells a component its form, and what is written for another one is not in the bundle. See [One app in several forms](https://www.fyrqo.com/docs/services#one-app-in-several-forms).
- 7206e30: Build a browser extension for Chrome and Firefox from an app or a named app: `adapter: extension({ … })` from `fyrqo/extension`. The popup, options, side panel, new tab and developer tools pages are pages of the app, with islands and stores. A background script and content scripts are compiled too, and `mount()` from `fyrqo/extension/client` draws a component into the page of another site. The build writes the manifest, a folder and a zip for each browser. See [Browser extensions](https://www.fyrqo.com/docs/extension).
  
  An adapter can set `assetsPrefix` and `pageFiles`, and gets `ctx.browser` to compile scripts and styles of its own for the browser.
- d886527: On the JavaScript server, a call of a Duoryn or Rust function costs less. The calls of all requests that came together are handed over together; before, each one woke the program or a thread of its own, which took longer than everything else about a short call. An endpoint that calls a short Duoryn function answers about 30% more requests per second on Bun, one that calls a short Rust function about 20% more.
  
  <!-- docs: none, nothing to write or to configure differently -->
- 98bf6fd: A server in Duoryn answers more of your endpoints itself: those that ask for the length of a text, cut it, fill it up,
  change its case, compare it or sort by it. Each result is that of JavaScript, also for `ß`, `İ` and emoji.
  
  Changes (Servers): with `--runtime duoryn`, endpoints with `text.length`, `text[0]`, `slice()`, `indexOf()`, `padStart()`,
  `padEnd()`, `toUpperCase()`, `toLowerCase()`, `a < b` of texts and `sort()` of a list of texts are compiled. They were left
  to the JavaScript. The JavaScript still answers a request where such a cut goes through an emoji.
  
  Changes (Servers): with `--runtime duoryn`, `async` functions of the app compile where each call of them has `await` in
  front. Before, one such function left the endpoint to the JavaScript. `Promise.all()`, `.then()` and `fetch()` still do.
- 498cb04: A server in Duoryn holds no worker for a request that waits. It takes 1,000 open streams at once, where it took 224 before,
  and answers its own endpoints beside them as fast as without them.
  
  Changes (Servers): `fyrqo build --runtime duoryn` needs Duoryn 0.17.0 or newer. With an older compiler the build stops and
  says so. Functions in `.duo` files on the other runtimes need no newer one.
  
  Older ones can alter some bytes of an answer that comes in parts, when a visitor takes it slowly.
  
  **What to do:** get the portable edition of 0.17.0 and name it in `duoryn.compiler`, also in your CI.
  
  Changes (Servers): with `--runtime duoryn`, `duoryn.workers` is how many requests can compute at once. Requests that wait
  for the JavaScript come on top, as many as `duoryn.waiting` says. Before, each of them held one of the workers, and the 225th got a
  503. Each one that waits takes about 135 KB, so a server with many slow requests or open streams uses more memory.
  
  Changes (Servers): with `--runtime duoryn`, an endpoint that Duoryn answers and that takes longer than
  `server.limits.requestTimeout` gives a 504. It was a 500. A stream may stay open for a day, where it ended after an hour.
  
  Changes (Servers): with `--runtime duoryn`, the JavaScript or the Rust server behind the program gets all headers of a
  request. Before, it got the common ones and those whose names stood in the code of the app.
  
  Changes (Servers): with `--runtime duoryn`, the headers of one answer take up to 32 KB, where it was 8 KB. The 502 for an
  answer with more has none of them. Before, it could have some, cookies included.
  
  Changes (Servers): with `--runtime duoryn`, `server.limits.bodyBytes` counts up to 1 GB. It was 256 MB at most.
- 332a837: `duoryn.waiting` says how many requests may wait at once in a server in Duoryn for the JavaScript or the Rust server behind
  it. It was fixed at 2,048. Without the option it follows the machine or the container: as many as fit into a quarter of the
  memory, about 1,990 requests for each GB, and into half of the processes that the system allows, at least 256.
- 498cb04: A server in Duoryn passes WebSockets on, so channels use them there too. The app behind it checks the origin,
  runs the hooks and keeps the limits, as it does without the program.
  
  Changes (Servers): with `--runtime duoryn`, a channel opens over a WebSocket. It got a 426 and went over SSE. As many
  can be open as the open files of the system allow (`ulimit -n`), and each takes two. An eighth stays free for requests, and
  the next ones get a 503 with `Retry-After`. An open one takes no place of `duoryn.waiting`.
  
  Changes (Servers): with `--runtime duoryn` and the app's JavaScript behind the program, a stop ends event streams of
  channels at once. With one open, it waited until the time for the stop was nearly over.
- 332a837: No fixed number holds a server back any more when it calls another one. An app whose requests each wait 50 ms for another
  server answered 1,360 requests a second with 512 visitors, and answers 9,730 now, typically in 52 ms where it took 403 ms.
  
  Changes (Requests): `server.fetch.connectionsPerHost` is `0` by default, which is no limit. It was 64, and further calls to
  the same origin waited their turn.
  
  **What to do:** set `server.fetch.connectionsPerHost` when a server that your app calls takes only so many requests at once.
  
  Changes (Requests): the Rust server keeps every connection to another server for reuse until `server.fetch.idleMs` is
  over. It kept 16 for an origin, and opened the others anew. `server.fetch.idlePerHost` still sets another number.
  
  Changes (Servers): the workers of a server on Bun, and the Bun beside a Rust server, run more than 256 `fetch` calls at once,
  Bun's own limit. A server with one process sets `BUN_CONFIG_MAX_HTTP_REQUESTS=65336` in its environment for that, as the
  Dockerfile in the guide does.
  
  Changes (Servers): on Node, Deno and Rust, as many new connections wait for the server as the system allows
  (`net.core.somaxconn` on Linux). It was 511 on Node and Deno and 1,024 on Rust, and more at once had to try again a second
  later. On a Unix socket the Rust server let 128 wait, and the next ones failed.
  On Rust, more than 32 processors no longer share the counters of a request.
- a62c147: Node answers up to twice as many requests a second, and its slowest answers come five to fifteen times sooner. `/hello` on one core of a laptop: 33,000 → 74,000 requests a second, the slowest 1% 15.6 → 1.0 ms. A page with a list of 50 rows: 15,400 → 27,500, and 15.6 → 2.8 ms. Posted JSON: 21,900 → 41,000, and 13.8 → 1.6 ms.
  
  - A request leaves the memory as soon as it is answered. Each stayed until the next full garbage collection, which the server stopped for again and again: `ctx`, `ctx.platform`, sessions and the properties of components had getters of their own, and V8 keeps what such a getter refers to. All objects of a kind now share theirs.
  - The signal of a request on Node is the one that aborts when the visitor leaves, not a copy that follows it.
  - An answer whose body is all there goes out in one piece with its headers, and with a `content-length`.
  
  Changes (Servers): on Node, an answer whose body is all there says how long it is, and has no `transfer-encoding: chunked` any more.
  
  <!-- docs: none, nothing changes for the code of an app -->
- 9e3b231: The JavaScript server needs much less processor time for a request, so it answers more of them. What a route has (hooks, guards, limits, header rules, a schema) is found out once, and a request runs only that. A step that has nothing to wait for goes on at once, and `ctx.url`, `ctx.platform`, cookies and the request id are made when something reads them. On Bun, a small JSON endpoint answers about twice as many requests per second, one that returns a `Response` of its own about half as many again, and one that checks its body about a quarter more. A file gains little: sending it is most of the work. The order of hooks, the checks, the headers and the texts of errors are as they were.
  
  `server.reserve` costs less too. On Bun the thread sleeps for a millisecond or two at a time, and nobody waits in the queue for the end of a rest: under full load the slowest of a hundred small requests takes about half as long as before. On Node and Deno a busy server rests less often and a little longer, for some five milliseconds in fifty.
  
  Two things no longer hold up the other visitors: an answer of more than 16 KB is compressed beside the thread that serves, and on Bun, on Linux, log lines wait for a slow reader of the pipe in memory, up to 16 MB, as they do on Node.
  
  Changes (Servers): on Bun, a GET or HEAD whose visitor has reset the connection before the server looks at it runs, when nothing needs the visitor's address: no log, trusted proxy, rate limit, audit event or code of the app reads it, and the answer is ready at once. Nobody gets that answer. Every other request of such a visitor is a `499` and runs nothing, as before.
  
  **What to do:** nothing in most apps. Code that a GET handler leaves running without `ctx.defer` or `waitUntil` reads `ctx.platform.clientAddress` before the handler returns: Bun does not know the address after the answer.
- 7719938: Pages need less processor time on the JavaScript server. The compiler writes an element as one text and reads each value where it stands, instead of making a list and a function for every value, a row of `<For>` is drawn without the parts that only a browser needs, and a page that waits for nothing is answered at once. A page with a list of 50 rows is answered about a third more often per second. The HTML is the same, byte for byte.
  
  Changes (Pages): the `client code` of a page or an island that draws a list with For is a few bytes smaller.
  
  <!-- docs: none, nothing to write or to configure differently -->
- 278f494: Pages take the Rust server about 40% less CPU time. Measured with a page of 50 rows and 64 connections: 63% more requests per second on one processor and 69% more on four, with a 99th percentile lower by more than a third. The rows of a list, the sides of a condition and the parts of a template are written straight into the page, not made as texts of their own first. A loop reads the items where the list has them. Texts of up to 22 bytes and the names of an object's fields need no memory of their own, and whole numbers and prices become text in a shorter way, with the same digits as `String(n)` in JavaScript.
  
  Changes (Rust): a CPU profile (`/_fyrqo/profile?cpu`) counts the time in the system's C library, such as `malloc`, `memcpy` and calls of the kernel. It left these samples out, so every other share looked too large. They show under the name of the function, without its callers, on a thread named `all threads`.
  
  In code of your own on the crate `fyrqo`: `Value::Html` holds an `Arc<str>`, and `Key` is a type of its own instead of an enum (`Key::fixed("name")`, or `"name".into()`).
- d5bd6aa: The Rust server answers more requests per second. Measured with 128 connections on four threads: a short JSON answer about 15% more, a checked JSON body about 30%, a page about 30%, a JSON 404 about 40%, and a small file of the `static` folder more than three times as many, each with a lower 99th percentile. A request finds its route with one search and goes straight to it, a JSON body is read and checked without copies, and a page writes only what is its own. Small files that are asked for again are kept in memory (up to 32 MiB); a changed file is served at once as before, as each request still asks the disk which version is there. A server with `compression`, `metrics`, `logs`, `telemetry`, `requestId`, `profile` or `trustProxy`, and an app with a `handle` hook, sessions, languages, or `api.version`, takes the general way and gains less.
  
  <!-- docs: none, nothing to write or to configure differently -->
- 498cb04: A log collector that stops reading holds up no visitor of the Rust server on Linux. Its lines wait in memory, up to 16 MB, and are written when it reads again. Before, every request that logged a line waited for it as soon as the pipe or the journal of systemd was full, and soon the whole server with them. A server that ends, on Rust and on Bun, waits for such a reader for a second at most.
- 40caae3: `fyrqo build --runtime rust` compiles regular expressions: `test`, `match`, `matchAll`, `replace`, `replaceAll`, `search`
  and `split`, with the results of JavaScript. Before, a file with one stayed JavaScript. An expression that the Rust
  server can't match in the same way, such as one with a look ahead, is still refused, and the message says why and what
  to write instead. The page What compiles to Rust lists them. The server of an app that has a regular expression is about
  1 MB larger; that of any other app is not.
- 498cb04: Changes (Rust): the CPU reserve (`server.reserve`) costs a Rust server about what it keeps free. Near the limit a worker thread that is about to start a request sleeps for a fifth of a millisecond, now one thread and now another, and the others go on. Before, a limit let two or three quick requests run at once and the others wait for each other: a server kept a quarter of its CPU free for a reserve of a tenth, and each request cost a wake-up of another thread. Requests that compute for long have a limit on how many run at once, as before.
- 332a837: Large uploads over HTTP/2 from far away are many times as fast, and calls of Duoryn functions have no fixed limit any more.
  
  `server.limits.unreadBytes` (8 MiB) is how much one HTTP/2 or HTTP/3 connection may send before the app has read it, on Node
  and the Rust server. An upload sends no more than this in the time of a way there and back. Node took 64 KB, so 10 MB
  needed 153 such ways: 7.8 seconds for a visitor 50 ms away. In the same test, where a program delays the connection, it is
  0.2 seconds now. On a real line it takes longer, as a new connection only gets to its full speed by and by. The Rust server
  took 1 MiB for one request.
  
  Changes (API): any number of calls of `.duo` functions can wait for a free process. The 1,001st failed with the error
  that 1,000 `calls of Duoryn functions wait already`. `server.limits.requests` limits the requests of a server.
- 98bf6fd: A server in Duoryn starts as many workers as the machine that it runs on can use. Under full load it answers more requests, and the slowest ones take a quarter as long.
  
  Changes (Servers): with `--runtime duoryn` and without `duoryn.workers`, the server computes 8 requests at once for each processor, and at least 8. It was 256 on every machine. When long calculations hold all of these places, other processes stand in for them. So as many calculations that never end as there are workers no longer stop the server: with twice as many, other requests wait about half a second once, and with eight times as many up to 13 seconds.
  
  **What to do:** nothing in most apps. Set a higher `duoryn.workers` when many requests of your app compute for long and short ones have to be fast beside them.

### Patch Changes

- d4a8b1e: Changes (Pages): Browsers allow a page some hundred changes of its address in ten seconds, then they refuse more. The client router starts and goes on where the app has used them up: it did not start, and every link loaded its page anew. `searchParam` keeps to the limit by itself, so a slider can be bound to one: the address follows at once at first, then five times a second, and ends at the last value. Setting it never throws.
- 98bf6fd: With `--runtime duoryn`, an endpoint that Duoryn answers reads a small JSON body in one go when its schema has only types, limits and lists of values: about 45% more requests per second for a `POST` with five lines, and 30% less processor time for each. What is strange about a body, such as a name that is there twice, goes the exact way as before, so the answers are the same.
- 5e8ecd3: `fetch` in server code takes less processor time for ordinary calls: an address with a method, headers, a text body and a
  signal goes out without a `Request` made first, and its answer is read with the platform's own `text()`. The limits of
  `server.fetch` hold as before. A GET or HEAD with a text body now ends with the same message on every runtime.
  <!-- docs: none, the behaviour the guide describes is unchanged -->
- 498cb04: A call from the Rust server to JavaScript that runs in Bun beside it costs a quarter less CPU.
- 0a4537c: On a Rust server, a route that stays JavaScript works with `revalidate`: it answered 500. A cached route and a job in Rust
  can also call the functions of `.duo` files that run in a program of their own, and those that are part of the server run
  beside the requests there, within `duoryn.processes`, and no longer hold up the others.
- d4a8b1e: A schema whose `default` does not fit its own rules gives the same errors every time. With `allOf` and a `$ref` that leads to it twice, TypeScript and Rust reported the wrong default for some values and stayed silent for others, and the checks that `fyrqo build` prints always reported it. Now all of them do.
  
  <!-- docs: none, a wrong result repaired -->
- 501bb19: A build for Tauri with the TypeScript runtime is treated as what it is, files without a server. The route report says `static` where it said `SSR`, `revalidate` is warned about, schedules are not counted on, and `fyrqo preview` shows the files the window gets. Before, only `staticAdapter()` was recognised.
- 498cb04: A build for Rust takes a type that a file exports with its other names: `interface Order { … }` and later `export { Order, total }`. It stopped before, as if the type were a value of another file.
  
  <!-- docs: none, a fault of the build -->
- 498cb04: The Rust server looks for a static file and reads it in one step, where it took three, each on another thread and back. A small file costs half the CPU, and twice as many are served in a second.
- 98bf6fd: A server in Duoryn sends the app's files with less work: it looks at each file once for a request instead of twice, and works out its date and tag only when the file has changed since the start.
- d4a8b1e: A JSON body with half of a character (`"\ud83c"`) or with a number beyond all numbers (`1e400`), sent to an endpoint in Rust behind the TypeScript server, gets a 400, as it does from the Rust server. It was a 500.
  
  <!-- docs: none, a wrong status repaired -->
- 0a4537c: An answer without a `Content-Type` keeps its bytes behind `revalidate`, on the JavaScript and the Rust server. The cache took
  it for a text, so an image or a file without a type came back damaged. Now only what is valid UTF-8 is kept, and everything
  else is made anew for each request. The copies that the build makes follow the same rule. A byte order mark at the start of
  a text stays there on the JavaScript server.
  
  A repeat with the same `Idempotency-Key` gets a text without a type as `text/plain` again on Bun, like the first request. It
  went out as `application/octet-stream`.
  
  Changes (Requests): behind `revalidate`, a text whose bytes are not UTF-8, such as one in `iso-8859-1`, is no longer kept, so
  the route runs for each request. It was kept with damaged letters.
  
  **What to do:** send texts in UTF-8 where you want a copy of them.
  
  Changes (Requests): on Node and Deno, a copy of bytes or of a stream without a type has no `Content-Type`, like the answer
  itself. It had `text/plain`.
- d4a8b1e: The Rust server keeps the small files that visitors ask for again and again in up to 1/64 of its memory (of the machine or the container): 32 MB of 2 GB, 1 GB of 64 GB. It was 32 MB on every machine, split between the threads, so that a machine with many processors kept no file above some hundred kilobytes. With 200 files of 20 KB in turn, an answer takes 24% less time of the processor on a machine with 16 threads.
  
  <!-- docs: none, the server does this by itself -->
- 498cb04: The Rust server reads a JSON body straight into the values the app gets: 40% less time for one of 16 KiB. A body over 64 KiB no longer holds up the other requests of its thread while it is read, which takes 20 ms for a megabyte.
  
  `ctx.kv` in memory, which also counts the rate limits, keeps its values in 64 parts. Clearing out what has expired stopped every request that used it, for 30 ms with 100,000 keys; now it stops those of one part, for less than a millisecond.
- e24dad8: With `--runtime duoryn`, a large body that the JavaScript refuses before it has read all of it, for example with a route's
  `bodyLimit`, gets that answer at once. Above about 10 MB the request waited for 12 seconds and ended with a 502.
  
  <!-- docs: none, the guide already says that such a request gets a 413 -->
- 278f494: Changes (Servers): a server in Duoryn tells the length of an answer that comes from the app's JavaScript also where the answer is longer than 4 MiB, so a browser shows how far a download is. An answer to `HEAD` says the same length as the one to `GET`, and no memory is taken for it.
  
  <!-- docs: none, a repair -->
- 278f494: On Node a request and an answer made of a text (or of `Response.json()`) are no longer made into Node's own classes for every visitor: that happens when something needs it, such as a body that is read, a copy, or `fetch` with the request. To an app both are what Node's own are, as a test compares over every field and method and over thousands of addresses. A posted body that is read whole comes straight from the connection. A small endpoint takes about a third less processor time, a page or a checked JSON body about a fifth.
  
  <!-- docs: none, nothing to write or to configure differently -->
- 98bf6fd: Changes (Servers): A static file that is replaced while the server runs is sent with its own date, tag and length, on Bun, Node, Deno and Rust. All of them now come from the same opened file as the bytes.
  
  Changes (Servers): Static files cost less processor time on Bun and Node. Bun answers with a file of 2 KB about 1.8 times as often as before, and with one of 20 KB about 1.5 times. Large files are still sent without being read into memory.
  
  Changes (Servers): On Bun, Node and Deno a slow disk, such as one over the network, no longer holds up other requests: when a few files in a row take longer than 2 ms, the next ones are read beside the server's other work for some seconds. On Bun, a file over 64 KB then goes out without `content-length`.
  
  Changes (Servers): A static file that becomes shorter while it is read is answered with a 500. Before, the connection broke off.
  
  Changes (Servers): On Bun, a small static file of a type that Bun does not know, such as a feed, a sitemap or a web manifest, has no `content-disposition` header any more. Bun had added `inline; filename="…"` by itself; the other servers never sent it.
- a326037: On Node, a request with a body no longer has all of its headers put into a `Headers` object only for the server to look at one or two of them. A small checked JSON body takes about 2% less time of the processor.
  
  <!-- docs: none, nothing that an app sees changes -->
- 0a4537c: An endpoint on Bun that answers `new Response('a text')`, bytes, a form or a file sends it a third faster: 124,000 instead of
  94,000 requests a second on four cores. The server opened each such body as a stream to hear whether it breaks half-way.
  Now it notes where an answer is made that its body is all there, and watches only those that can break.
  
  <!-- docs: none, nothing to write or to configure differently -->
- 278f494: A page asks for no copy of the platform any more: the object an app gets as its platform is made when the app reads it, and the framework itself reads the host's. That saves a small page about 4% of its processor time on Bun.
  
  <!-- docs: none, nothing to write or to configure differently -->
- 0a4537c: A JSON body sent to an endpoint with a schema costs a server on Bun about 5% less: its size is read once instead of twice, and
  there are fewer steps between the text and the checked value.
  
  <!-- docs: none, nothing to write or to configure differently -->
- 5e8ecd3: Deno answers more requests with less waiting. What a request carries across `await` is kept in Deno's async context itself, where Deno's own `AsyncLocalStorage` holds each request in memory until a full garbage collection. That stopped the server for some milliseconds many times a second. And an answer made of a text gets its headers and Deno's own classes only when something asks for them. A small endpoint takes about a third less processor time, a page 40% less, a checked JSON body a fifth, and the slowest 1% of the answers come two to six times sooner. The queue of a busy server asks for the signal of a request only when that has really waited: on Deno this took as long as a small answer.
- 0a4537c: Pages with lists are drawn with about a fifth less work on a JavaScript server: short texts are escaped without a pattern, the
  rows of a list are made in one loop, and an attribute written as a template literal has its name in the markup already. The visitor's address
  is asked for only when the app reads it.
  
  <!-- docs: none, nothing to write or to configure differently -->
- d4a8b1e: A server on Node or Deno under full load answers its slowest requests two to three times sooner. To keep the reserve (`server.reserve`) it rested for five milliseconds at a time. Now its thread sleeps for half a millisecond, more often, as the server on Bun did for one. The slowest 1% of the answers with small JSON: 6.7 → 3.5 ms on Node and 7.1 → 2 ms on Deno, with as many requests per second as before.
- 498cb04: A request to a Rust server passes the steps that its route has no work for. What an app and a route use (hooks, schemas, rate limits, header rules, languages, plugins) is found once and not asked again for each request, and a route without a param is looked up by its address, however many routes there are.
- 0a4537c: On Bun 1.4, an endpoint that answers `new Response('a text')` without a `Content-Type` sends `text/plain;charset=utf-8`,
  as it does on Bun 1.5. It went out as `application/octet-stream`, which browsers download instead of showing it.
  
  Changes (Servers): on Bun 1.4 such an answer has its type in `headers` from the start, so `server.compression` compresses it
  there too.
  
  <!-- docs: none, nothing to write or to configure differently -->
- 278f494: A server writes a template in an attribute, such as an `id` made of a word and a number, with less work: its words are markup when the app is built, and each value between them is escaped by itself. The HTML is the same. A page with a list of 50 such rows takes about 15% less processor time on Bun.
  
  <!-- docs: none, the same HTML with less work -->
- 498cb04: The Rust server answers a request for a WebSocket with another version of the protocol than 13, or with none, with a 426 that names 13, as the servers on Bun and Node do. It opened the connection before.
- a326037: A Rust Worker is built with version 0.10 of the `worker` crate. A panic still ends its own request only: the crate itself
  would end the whole isolate now, with the requests of others that run in it.
  
  Changes (Hosts): a crate of your own that uses `worker` for a Rust Worker needs the same version, 0.10.
  
  **What to do:** set `worker = "0.10"` in that crate's `Cargo.toml`.

## 0.32.0

### Minor Changes

- c584b29: A server in Duoryn answers endpoints that set cookies and headers by itself. `cookies.set('theme', theme, { maxAge: 3600 })`, `cookies.delete('theme')`, `ctx.setHeader('x-shop', name)` and `url.searchParams.has('q')` compile, with the same headers as on every other server. Until now such an endpoint stayed JavaScript, and its requests were passed on.
- c584b29: Endpoints that read a number compile to Duoryn: `Number(text)`, `parseInt(text)`, `parseInt(text, 10)` and `parseFloat(text)`, with JavaScript's results for blanks, `0x1f`, `1e400` and texts that are no numbers. `Number(url.searchParams.get('page') ?? 1)` kept an endpoint in JavaScript until now.
- a2f91d3: The code that stays JavaScript beside a Rust server, or behind a server in Duoryn, gets more processes when it needs them. `backend.processes` is `'auto'` now: one process of Bun runs, and another starts each time that those that run are busy with computing while more calls wait, up to the processors the server uses. An endpoint that makes 41 KB of JSON in JavaScript answers twice as many requests a second with 4 processors. Calls that only wait for a database or another server need no further process, and neither does an app that few people use.
  
  Changes (Servers): with the Rust runtime, `backend.processes` is `'auto'` and no longer `1`, so busy JavaScript can run in several processes. Each has the app's modules, and what they keep, for itself, as with several `server.workers` on Bun.
  
  **What to do:** set `backend.processes: 1` when a module of yours that stays JavaScript keeps something that all visitors share, such as a counter or a list in a variable. `ctx.kv`, sessions and rate limits need nothing: the Rust server has them.
- c584b29: An app with Rust of its own has its Rust server behind a server in Duoryn. `fyrqo build --runtime duoryn` compiles the endpoints it can to Duoryn, and the Rust server has the rest: your endpoints in Rust, and TypeScript that compiles to Rust. Bun runs beside it only for code that stays JavaScript. Until now Bun had all of that and called your Rust functions one by one. An endpoint that calls a Rust function answers twice as many requests a second.
  
  Changes (Servers): a build with `--runtime duoryn` of an app that has a crate starts with `dist/server/app` and has no `dist/index.js`.
  
  **What to do:** start such a build with `dist/server/app`, `fyrqo start` or the `Dockerfile` that the build writes.

### Patch Changes

- 4c26d02: A production build also prints the check of a schema with `$ref`, `oneOf`, `allOf`, `not` or a boolean schema, for JavaScript, for Rust and for a server in Duoryn. Until now such a schema was read again for each request, or its endpoint stayed JavaScript beside a server in Duoryn. The answers stay the same, also the text and the order of what is wrong. A schema that contains itself is checked as before.
  
  Measured with whole servers on four processors and 64 connections: a `POST` with a list of 20 objects, each one of three kinds (`oneOf`), has 61% more requests a second in Bun and 37% more in Rust. One with `allOf` and `not` has 16% more in Bun. The checks of three such schemas add 9 KB to the server's code in JavaScript and 21 KB in Rust, and a JavaScript build of the measured app takes 0.43 s in place of 0.38 s.
- a2f91d3: Functions of `.duo` files that are compiled into a Rust server work with Duoryn 0.12 and 0.13. Each call of one stopped with "it needs something that only a program of its own has". With an older Fyrqo, build such a server with Duoryn 0.11.1.
- c2affbc: Changes (Data): `ctx.files` on R2 refuses the keys that every other store refuses (`..`, an absolute path, an empty part, a backslash), as the Rust Worker does. So does `memoryFiles()` of `fyrqo/test`.
- 4c26d02: Loops over lists and texts are faster in a Rust build. A loop that reads a list by its index (`xs[i]`) needs a third of the time, 3.8 ns an item in place of 11.5 ns. `for…of` with a sum needs half, 2.7 ns in place of 5.5 ns. Counting the commas of a text with 20,000 letters takes 0.11 ms in place of 0.79 ms. An item is read where it is and not copied, a letter is compared without making texts, and a limit that the loop does not change is found out once.
  
  In Bun such loops are still faster: a list needs less than 1 ns an item there.
- 4c26d02: A `for…of` loop that fills a variable from outside the loop (`let last = 0; for (last of xs) {}`) no longer compiles to Rust with a wrong result: after the loop the variable still had its old value. The build now stops there or leaves the code to JavaScript, as with other code that has no form in Rust. Write `for (const x of xs) last = x`.
- 4c26d02: `Map` and `Set` compile to Rust in the function that makes them, with `size`, `get`, `has`, `set`, `add`, `delete`, `clear`, `for…of`, `[...seen]`, `keys()`, `values()` and `entries()`: `const seen = new Set(ids)`. Keys keep their order and count as in JavaScript. One at the top of a module, `const LABELS = new Map([['de', 'Preis']])`, compiles as long as nothing changes it. Such code stayed JavaScript until now, and the Rust server called it in Bun. An island with one in its HTML is rendered on the Rust server too.
  
  Counting 2,000 words takes 0.4 ms with a `Map`, and 8.6 ms with an object that is copied for each word (`{ ...counts, [word]: n }`), which was the way to write it for Rust. Adding a number to a `Set` or asking for one takes about 45 ns. Bun is faster at both: 0.08 ms for the words, about 16 ns for a number.
- c2affbc: Changes (Servers): a page with `revalidate` is answered from its stored copy whatever headers a request has. Only the build can ask for a page as it is written to a file.
- c2affbc: Files in `public/` whose name begins with a dot are treated alike on every host.
  
  Changes (Hosts): the build no longer copies names in `public/` that begin with a dot (`.env`, `.git/`) to the output, so Vercel, Netlify, static hosts and a bucket don't get them either. `/.well-known/`, `.htaccess`, `.nojekyll` and `.assetsignore` are still copied. The build names what it left out.
  
  **What to do:** set `server.static.dotfiles: true` to copy all of them.
- c584b29: Rust functions called from a TypeScript server give their results back together: one wake-up of JavaScript serves all that ended since the last. A route that calls a short Rust function answers about an eighth more requests.
- a2f91d3: On a server in Duoryn, `server.limits.requestTimeout` counts only for the endpoints that Duoryn answers. It also ended answers of your JavaScript that took longer as a whole, such as a stream of events or a large download from a route. Short endpoints are faster: an address without parameters is found at once, and an endpoint that repeats nothing needs no timer.
- c2affbc: Changes (Rust): an `Idempotency-Key` that is not plain text gets a 400, as on the TypeScript servers. The request ran without a key until now.

## 0.31.0

### Minor Changes

- 51734f6: A server in Duoryn answers more endpoints itself: those that name headers (`json(data, { headers: { 'cache-control': 'no-store' } })`), answer with a text or nothing (`new Response('ok')`), redirect, or read a cookie with `cookies.get('theme')`. Until now such a route stayed with the JavaScript beside it.
  
  What only counts in a function (`i++`, the position in a list, its length) is a whole number in Duoryn now. A loop that counts and uses `%` takes a fifth of the time, and `a % b` of other whole numbers about half.
- 51734f6: A handler that takes what it uses from the context in its parameter is compiled to Rust: `export const GET = ({ cookies, session, request, kv }) => …`. Such a handler stayed JavaScript until now, which Bun ran beside the Rust server, and only `(ctx) => …` was compiled. Taking `params`, `url` or `locals` by name no longer makes a copy of the whole context.
- 51734f6: A server in Duoryn sends the app's files itself: scripts, styles, images and what is in `public/`, with the same headers as before. Until now each of them went through the JavaScript beside it. A small file goes out more than four times as often as from Bun alone. It does so in every app, also in one whose routes are all answered by JavaScript. Prerendered pages and parts of a file (`Range`) stay with the JavaScript.
- 51734f6: A Rust server keeps an object with up to 16 fields as a plain list, and the names that an app's code writes are no longer copied for each object. Reading the JSON of a request takes a quarter to a third less time (0.19 → 0.14 ms for 1,000 small records, 0.58 → 0.37 µs for an order with two items).
  
  Changes (Rust): `fyrqo::js::Object` holds `fyrqo::js::Fields` in place of an `IndexMap<String, Value>`. `get`, `get_mut`, `insert`, `shift_remove`, `iter`, `keys`, `values`, `retain`, `extend` and `collect` work as before; the names it gives are a `Key`, which is read as a `&str`. An object is still made from an `IndexMap`.
  
  **What to do:** in your own Rust code, use `key.to_string()` where a `String` was cloned from a name, `set_new` in place of `entry(…).or_insert(…)`, and `into_iter()` in place of `drain(..)`.
- 6cad00b: `resolveMessage(message(value))` finds the texts of the documents that `i18n.content` names, in the language of the request and while prerendering. An app no longer exports its catalogs and looks the texts up by itself. `fyrqo dev` and the build name each value that has no catalog entry. The browser gets no catalog of these texts: give an island the translated text as a prop.

### Patch Changes

- 0bd706a: The Cloudflare adapter follows `server.static.dotfiles`, as every other server does.
  
  Changes (Hosts): files in `public/` whose name begins with a dot are no longer uploaded to Cloudflare. `/.well-known/` stays.
  
  **What to do:** set `server.static.dotfiles: true` to serve such files.
- 0bd706a: On Deno, an answer with a control character in a header value is a 500 for its request, with a line in the log, as on Node and the Rust server. An example is `redirect()` to an address with such a character.
  
  Changes (Servers): on Deno an answer whose header value has a control character is a 500, and the server goes on.
- 2207468: Works with Duoryn 0.11.1. Until now a build with `.duo` files or `--runtime duoryn` stopped there with "this code never runs", as this release refuses a line in the generated code that the older ones let pass.
  
  `fyrqo build --runtime duoryn` says when the installed Duoryn is older than 0.11.1. Servers made by those can keep files open when a request crashes, until they take no more clients.
  
  Update Duoryn to 0.11.1 and build servers in Duoryn again.
- 6cad00b: `:lang(th, my)` works in Chrome. It knows only one language there and ignored such rules without a word. The CSS build and `fyrqo dev` write the list out as `:is(:lang(th), :lang(my))`, which is as specific.
- 6cad00b: `locale()` of `fyrqo/i18n` is `ctx.locale` in all code of a request. It gave the source language in `head`, loaders, actions, endpoints and hooks, so a helper that uses it wrote the title of a translated page in the wrong language. The same holds for `formatLocale()`, `localesFor()`, `resolveMessage()` and `plural()` there.
  
  Without `i18n`, `locale()` gives the language of the app (`app.lang`, or `en`). It gave an empty text, which `Intl` refuses.
  
  Changes (Languages): text that code outside of components takes from `fyrqo/i18n` is in the visitor's language now, also in a loader or an endpoint.
  
  Changes (Pages): an app with islands loads other `client code` for it, `at most 0.1 KB more` with Brotli.
- 0bd706a: On the Rust server, a variable at the top level of a module (`let closed = true`) keeps its value when a change of it panics. It read as `undefined` from then on, and no later change counted.
- 0bd706a: `oxc-parser`, the one package that `fyrqo` installs, is at 0.164.0 and asked for with that exact version. An install gets the version that Fyrqo was tested with.
- 0bd706a: Every server takes one valid `Host`.
  
  Changes (Servers): a request with two `Host` lines, or with a value that is no host, gets a 400 also on Deno, Node, the Rust server and versions of Bun before 1.5.
- 6cad00b: A refactor that only renames a slot of a message keeps its translations. `{props.minutes + 0} min read` is `{0} min read`, and as `{props.minutes}` it is `{minutes} min read`: `fyrqo i18n extract` now writes the new name into each translation and leaves an approved one approved. Other words, another number of slots or another order still need a look.
- 0bd706a: A route that stays JavaScript beside the Rust server reads the headers of a request rightly when one of them comes on several lines.
- 0bd706a: A build for Rust says when it can't read an option of a route.
  
  Changes (Build): a build for Rust stops at an option of a route, a channel or `src/hooks.ts` that is not a `const`, such as `export let rateLimit`, and at `before` or `after` as a function.
  
  **What to do:** write `export const rateLimit = …` and `export const before = [auth]`.
- 0bd706a: A build for Rust compares the hooks, rules and limits of every route, layout, channel and the hooks file with those that the app has when it runs, and stops where it can't read them. A quoted name, `{ 'before': [auth] }`, is read too.
  
  Changes (Build): a build for Rust stops when `before`, `after` or `rules` of `route()` come from a constant, a spread or a contract, when a spread or a second key after them may replace them, when other code changes a list of hooks, when a handler of a channel such as `join` is made by a call, and when `route()`, `implement()` or `background()` is a function of the app's own.
  
  **What to do:** write the hooks in the `route()` itself, after any spread, `route({ ...docs, before: [auth] }, …)`, and a channel's handler as a function of its file, `export function join(conn) { … }`. Give an own function another name. The build names each place.
- 0bd706a: An import of a `.server.ts` file that has a query, `./db.server.ts?v=2`, stops the browser build, as one without a query does.
- 6cad00b: `css.missing` sees styles that only another service loads. The build of one service was silent when a shared component had its rules only in a stylesheet of the other one. It now names the class, the stylesheet, the component, the page and the service, also without `css.split`.
- 51734f6: `ctx.clientAddress` is `undefined`, as on Bun, when a server in Duoryn listens on a local socket. It was an empty text.

## 0.30.0

### Minor Changes

- ab3e9f5: Functions of `.duo` files are compiled into a Rust server. Until now the server started a second program for them and called it over a local socket. The build writes them as Rust source and compiles it with the rest: one program, and nothing beside it. They also run where there was no way before: in a Rust Worker on Cloudflare, and in a Tauri app with its server code in Rust. The source does not depend on the system, so a Rust server on macOS, Windows or ARM has them in it too; it was tried on Linux with x86-64.
  
  A short call takes 0.0006 ms in place of 0.006 ms, and a long calculation is about a tenth faster. A call with many records takes longer than in the program: 0.16 ms for 1,000 in place of 0.09 ms. The [guide](https://www.fyrqo.com/docs/duoryn#when-it-is-worth-it) has the table. A function that ends with a mistake, never ends or calls itself without an end fails alone, and other requests go on. Functions that need files, a network connection or an environment variable keep the program.
  
  Nothing in the app has to change. The build prints `compiled into the server` for each file that is.
- 134f0da: A server in Duoryn, experimental: `fyrqo build --runtime duoryn` compiles the endpoints it can to a Duoryn program that has the public port, and starts the app's JavaScript beside it in Bun for everything else. The build lists which routes go where, and why. It runs on Linux with an x86-64 processor. New option `duoryn.workers`. See [the guide](https://www.fyrqo.com/docs/duoryn#a-server-in-duoryn).
  
  A build with the Bun adapter that listens on a local socket now says so at its start, and no longer that it runs jobs alone.

### Patch Changes

- 4d93cc6: JavaScript beside a Rust server needs less memory for large answers. The buffer that it sends them from was made anew after each send, and kept what a busy server had already taken: with 32 requests at once for 40 KB of JSON the process had up to 289 MB. It has 56 MB now, and answers 5 to 17% more of these requests.
- 02f160b: In a build for a JavaScript server, a `const` or `enum` value of a schema with a field `__proto__` is compared as JSON has it.
- 02f160b: JavaScript servers keep a field named `__proto__` in the data that goes to the browser, and a param of that name (`/[__proto__]`) in `params`, as the Rust server does. Both were left out.
  
  Changes (Pages): an app with islands loads other `client code` for it, `at most 0.1 KB more` with Brotli.
- 02f160b: The Rust server compares a value with a `const` or `enum` value of a schema as deep as the JavaScript server does. They differed for an empty list or object with exactly 64 levels around it.
- 4d93cc6: Both servers spend less of the processor on each request, most of all on small ones.
  
  - **Rust**: what every request takes along (the app's stores, the server's settings) has a copy near each processor, so more workers get in each other's way less. A request is copied less often, headers are looked up by names that are read once, a connection keeps one timer for all its requests, and while nobody waits a request is let in without a lock.
  - **JavaScript** (Bun, Node, Deno): a route without params is found by its address, the route lists and stores are looked at once, and an endpoint goes through fewer steps. The body of a `GET` is not asked for, and on Bun an answer of `Response.json()` stays whole instead of becoming a stream.
  
  The same app before and after on four processors of a server, with 64 connections (requests a second):
  
  | | Rust | JavaScript on Bun, four processes |
  | --- | --- | --- |
  | A small JSON answer | 52,200 → 80,600 | 56,300 → 74,800 |
  | A checked `POST` | 35,000 → 59,500 | 42,000 → 51,500 |
  | A call of a short `.duo` function | 20,400 → 25,400 | 21,500 → 25,400 |
  
  The slowest 1% of the small answers took 1.0 ms in place of 1.8 on Rust, and 2.5 ms in place of 3.1 on Bun.
  
  For Rust code of your own that builds a `ServerPlatform` by hand: what the server gives every request is in its `host` now, made with `ServerPlatform::of(host)`.
- 02f160b: A field named `__proto__` is a field like any other in a schema, also in the OpenAPI document.
  
  Changes (API): an RPC contract whose message has a field `__proto__` stops with `Invalid RPC field __proto__`, because a field name of Protobuf begins with a letter. It was accepted until now, and the field was left out of the message without a word.
- 82e51bf: A TypeScript server under full load leaves a tenth of the processors free, as `server.reserve` says. With quick requests it used all of them until now: they finish one after the other, so there was never a second one to hold back. The server now rests for a moment every few milliseconds while it is above its share. Its processes add up what they use, so one with more to do than the others may take what they leave.
  
  Measured with four workers on four processors: they use 90% to 91% in place of 96% to 97%. With 256 connections asking for a small JSON answer, half of the health checks are answered within 5 ms in place of 9 ms on Bun, 12 ms in place of 48 ms on Node, and 8 ms in place of 23 ms on Deno.
  
  Changes (Servers): a TypeScript server at its limit (`server.reserve`) answers fewer requests a second. On Bun, a small JSON answer comes 10% less often with 64 connections, 11% with 256 and 15% with 2,000, and a `POST` with a checked body 10%, 6% and 7%. On Node it is 6% to 7% with 64 connections and on Deno 8% to 10%, and with 256 connections no difference that stands out from one run to the next. Below the limit nothing changes.
  
  **What to do:** nothing in most apps. `server.reserve: 0` turns it off, and the server uses all of the processors again.
- ab3e9f5: A Rust server writes the JSON of its answers in about half the time, 0.03 ms in place of 0.07 ms for 1,000 small records: texts are copied in runs and not letter by letter, and numbers without a text of their own in between. The arguments of a call to JavaScript or to a `.duo` function are no longer copied to be checked.
- 117f572: A Rust server with JavaScript beside it shows a list or an object of a module as it is after that JavaScript changed it: `todos.push(todo)` in an endpoint that stays JavaScript, and a loader that returns `todos`. The compiled code had a list of its own, which stayed as it was at the start.
  
  A function that stays JavaScript and changes a list that it is given, `put(todos, todo)`, no longer ends the request with a `500` ("changed argument 1: Rust keeps the value as it was"). What calls it stays JavaScript with it, where that reads the list again. The same goes for a method of a package that has the name of one of a list, such as `cache.set(post)`.
  
  An island whose `computed()` reads a `let` that changes after it sees the last value with the Rust server too: `let a = 1; const twice = computed(() => a * 2); a = 2` is 4. The Rust server used the value from before the change.
  
  Changes (Rust): a constant of a module that JavaScript beside the server changes, or may change, stays JavaScript with the code that reads it. So does code that gives a list or an object to a package and reads it again after that. A component can't stay JavaScript: the build prints a warning where one gives a package a list or an object that it or the page reads again. The browser alone renders an island with such a `computed()`. The build lists each with its line and reason. With `backend: { javascript: 'refuse' }` nothing changes for the first two, since no JavaScript runs beside that server.
  
  **What to do:** nothing for the same results as with Bun. To have the code in Rust again, keep data that changes in `ctx.kv`, `ctx.db` or a store: each process has its own copy of a module's list anyway. Give a package the text that it needs, `render(post.text)`, and not the whole object, or in a component a copy, `render(structuredClone(post))`. Put a `computed()` after the last change.
- 1a7c261: `for (let i = 0; i < n; i++)`, `while` and `do … while` compile to Rust, with `break`, `continue` and labels. A function with such a loop stayed JavaScript until now, and the Rust server called it in Bun. Numbers count as in JavaScript. Counting the prime numbers up to 20,000 with two loops takes 0.53 ms; the same written by hand in Rust takes 0.40 ms, and Bun needs 0.42 ms. Reading lists and texts is slower than in Bun: 11 ns for an item by its index and 5 ns with `for…of`, where Bun needs less than 1 ns.
  
  The compiler to Duoryn takes `%` too.
  
  Changes (Rust): a function given to `ctx.defer()` that reads a variable which changes after that stays JavaScript, and so does a `var` in a block with the name of another variable of the function. The Rust server used the value from before the change. With `backend.javascript: 'refuse'` the build stops there and says what to write.
  
  **What to do:** nothing in most apps. To have such code in Rust, give the function a copy, `const now = n`, and leave out the second `var`.
- 4d93cc6: A release build of a Rust server optimizes the app and its crates as one program (`lto` and one code unit in the generated `Cargo.toml`). The program of a small app has 10.7 MB in place of 16 MB. The build takes longer: 55 s in place of 23 s on a fast laptop with six jobs, 86 s in place of 24 s on a server. `rust: { release: false }` still builds fast, for a try.
- 7c90aed: The Rust server answers more requests under full load, and keeps a tenth of the processors free as before (`server.reserve`). It let in one quick request at a time or two, and so used 80% of four processors on average. Now it comes to the 90% that it may use. Measured on four processors with 64 and 256 connections: a `POST` with a checked body 37% and 20% more requests a second, and the slowest one in a hundred after 2.6 ms in place of 4.9 ms, and 9.7 ms in place of 19 ms. A small JSON answer has 13% and 20% more. Below that load nothing changes.
  
  Calls of `.duo` functions from a Rust server wait less for each other: a process gets the next call as soon as it has answered one. Calls that take 0.9 ms are 16% more a second, very short ones 8%.
  
  Two things stay as they are on purpose. A Rust server on four processors has three processes for these functions, so that a tenth of the machine stays free. And a process has one call at a time, so that a function that stops ends only its own call: many very short calls at once are slower than WebAssembly in Bun.
- 1a7c261: Many short calls of `.duo` functions at the same time are up to twice as fast. While all processes of the Duoryn program are busy, a short call is sent before the ones ahead of it have their answer, so a process goes from one to the next without a wait. A server on four processors, with 64 connections and one call in each request: 176,000 requests a second in place of 84,000 on Rust, and 150,000 in place of 123,000 on Bun.
  
  A call that stops its process or never ends still fails alone. Those behind it have not begun by then and go to another process, so none runs twice.
- 4d93cc6: Rust servers: a stop whose time is over (`server.shutdown.timeout`) now waits until the JavaScript process it ends is gone, instead of returning a moment before.

## 0.29.0

### Minor Changes

- 6d72f37: Name the system the server runs on when the build runs on another one: `backend: { system: 'linux-arm64' }`, `system` of a named app, or `fyrqo build --system linux-arm64`. It decides how the Rust server, `rust:` functions and `.duo` files are built. Rust compiles for another system with the target, linker and C compiler that you have installed; without them the build says what is missing. An adapter can say the system of its host (`system`). Without the setting nothing changes. A build with `rust:` functions now prints a line that says how they run.
- 3c66269: A Rust server calls the functions of `.duo` files itself, in the program beside it, where Duoryn has a native form (`linux-x64`). An app whose other code compiles to Rust needs no Bun on the server for them any more. In `catch`, `failed` of a `DuorynError` compiles too. In an app's own crates, `Error::failed()` says the same. The server and the JavaScript beside it share the limit of `duoryn.processes`, and each process of them has at least one.
  
  Changes (Rust): on `linux-x64`, a Rust server has one file `fyrqo-duoryn` next to it in place of WebAssembly in the JavaScript beside it, and starts one process of it with itself. If that file is missing or is not made for the system, the server does not start, and says why.
  
  **What to do:** copy the output folder with its file permissions, because the server has to start that file. The server needs a temporary folder that it can write to.
- a04e635: Experimental: the functions of `.duo` files run in a program beside the server where Duoryn has a native form: on Linux with an x86-64 processor (`linux-x64`, also Alpine), for Bun, Node and Deno. The server starts it with the first call, talks to it over a local socket and ends it with itself. Its functions may use files, the network and databases, and run at the same time as the server and each other. `duoryn.processes` sets how many processes there are at most in the whole server, `duoryn.timeLimit` how long a call may take (30 seconds without it). Everywhere else, and in islands, the functions run as WebAssembly as before, with the same results. The build picks the form and prints it for each file, such as `lib/prices.duo: program (linux-x64)`. It stops for a function that needs what the server's form has not, and names the function and what it needs.
  
  Changes (Languages): on `linux-x64` with Bun, Node and Deno, the build writes one file `fyrqo-duoryn` next to the server's code, and no `.wasm` files for the server.
  
  **What to do:** copy the output folder with its file permissions, because the server has to start that file. The server needs a temporary folder that it can write to. Deno with single permissions needs `--allow-run` and `--allow-write` too.
  
  Changes (Languages): on `linux-x64` with Bun, Node and Deno, a call no longer holds up the server's own thread. One that takes longer than `duoryn.timeLimit` fails with an error that names the setting, where an endless loop stopped the server before. A mistake in a function still fails its call with a `DuorynError` whose `failed` is `true`. It now ends the process it ran in, and the calls in other processes go on.
  
  **What to do:** set `duoryn.timeLimit` when a call may take longer than 30 seconds.
- 6b51e1a: `backend: { processes: 2 }` runs the JavaScript beside a Rust server in more than one Bun process. A call goes to the one with the fewest at work, and one that ends takes only its own calls with it. Each has the modules of the app, and what they keep, for itself.

### Patch Changes

- 5d8c09a: The Rust server resolves `..` after a path segment such as `a:` in an address that also has a character the URL parser rewrites, as the JavaScript server does: `/files/a:\..` is `/files/`. It kept the segment, so the path that the app saw, or was redirected to, had it at its end.
- eb0d22b: A call of a Duoryn function that stops after it has started another program fails at once, with its reason, on a JavaScript server as on the Rust server. It failed only at `duoryn.timeLimit`, and with one process the calls after it waited until that other program ended.
- bd86eba: `fyrqo/test/dom`: a request with a form, a file or a `Blob` as its body reaches the app in a test that also has a DOM. The DOM's own `FormData`, `File` and `Blob` replaced those of Bun there, and Bun sent `[object Object]` or `[object Blob]`. A form of the page and its file inputs work as before.
- 59564b3: `rust:` functions build in the official Rust image for Alpine. The build of the addon failed there, because Rust puts musl's C library into everything it makes, which a library that Node loads can't have.
- a304648: `fyrqo/test/dom`: a WebSocket that a test opens to a server it has started is no longer refused as one of another site. The DOM's own `WebSocket` replaced that of Bun and named `http://localhost` as its origin. It is Bun's now, as `fetch` was already.
- ba10339: The Rust server sends what an answer had before its stream broke. When both came at the same moment, the visitor got an empty connection, without the status and the part that was ready. The visitor still sees that the answer is not whole, and `handleError` is told as before.

## 0.28.0

### Minor Changes

- f69c52d: Experimental: call functions of your app's own [Duoryn](https://www.duoryn.com) files from TypeScript. `import { total } from 'duo:lib/prices'` calls `total` of `src/lib/prices.duo`, which the build compiles to WebAssembly: in server code on Bun, Node, Deno, Cloudflare and Vercel's Edge runtime, in islands, in `fyrqo dev`, in `loadApp`, and in the JavaScript beside a Rust server. `fyrqo sync` writes the types. The compiler is yours to install: name it with `duoryn.compiler`, `FYRQO_DUORYN` or the `PATH`. Apps without a `duo:` import are built as before. See the new guide page, "Duoryn functions".
- 5fa312c: Rust builds: an endpoint's method, a loader or an action that can't be compiled stays JavaScript as a whole, in Bun beside the server. So a route may give `ctx.request` to a package (`auth.handler(ctx.request)`), answer with a package's `Response`, use `for await`, or keep a package's object. Before, the build stopped there. Hooks, guards, limits, error pages and the page's HTML are still Rust. `ctx.kv`, `ctx.db`, the session, jobs and channels are asked of the Rust server, so nothing is kept twice. The guide lists what still stops the build.
  
  New in Rust: `Body::sized(size, stream)` is a stream whose length is known.
  
  Changes (Rust): the build goes on for an endpoint's method, a loader or an action that it can't compile, where it stopped before: they stay JavaScript, and Bun runs beside the server. The build lists each one with its line and reason. With `backend: { javascript: 'refuse' }` the build stops as before.
  
  Changes (Rust): the chunks in `Body::Stream` have a type of their own, `Chunks`, which knows the length of the body.
  
  **What to do:** Rust code that makes one as `Body::Stream(Box::pin(stream))` writes `Body::stream(stream)`.

### Patch Changes

- c5c72a6: `ctx.cookies.get('toString')`, and other names that every JavaScript object has, give `undefined` when the request has no such cookie. A cookie named `__proto__` can be read.
- bd5e74c: An app with `duo:` functions that is built on Windows has their WebAssembly beside the server. It was missing there, and the first call failed.
- 3803292: A TypeScript server that shares its core with other programs answers health checks in time while it has more requests than it can serve. It took itself for idle there, because it got less than its core, and a health check waited for every request that had come before it, for seconds.
- 62b0931: Two names of an app no longer become one in a Rust build. `$n` and `_dn` had the same name there, so `$n - _dn` gave 0 without a word. The same held for `é` written in two ways, and `cargo build` failed for a `let` named `x_init` beside a `let` named `x`. A name with a letter that Rust does not have compiles too.
- 62b0931: A Rust build of an app with a name such as `größe` compiles when the page uses it inside `<Suspense>` or another boundary, or the server in `ctx.defer()`. Before, `cargo build` failed with an error about a moved value.
- c5c72a6: A body that `ctx.request.json()` or `ctx.request.formData()` can't read is always a 400. The TypeScript server answered with a 500, and logged an error, when unreadable JSON came without a JSON `Content-Type`, or when a body was no form. The Rust server read a body as a form when its `Content-Type` was another one; it now says `Expected a form` too.
  
  Changes (API): an endpoint such as those under `/api/…` answers with a `400` instead of a `500` when it reads a body as JSON or as a form and the body is neither. Nothing is logged for it any more.
  
  Changes (API): the answer to JSON that can't be read says `Invalid JSON`, where the TypeScript server said `Something went wrong`.
  
  Changes (Rust): an endpoint such as those under `/api/…` that reads a form answers with a `400` when the Content-Type of the body is not one of a form (URL-encoded or multipart), or when there is none, as on the TypeScript server. The Rust server read such a body as a form.
  
  **What to do:** clients that send a form to a Rust server without a Content-Type have to name it. Browsers and `fetch` with a `FormData` or `URLSearchParams` do.

## 0.27.0

### Minor Changes

- 0cc189f: Rust builds keep going when server code calls an npm package. The call stays JavaScript, the rest of the file is compiled, and the server runs that JavaScript in Bun beside it (`dist/server/beside.js`). The build lists each piece that stays, with its line and its reason. `backend: { javascript: 'refuse' }` stops the build there, as before. Apps whose server code compiles as a whole are not changed and need no Bun. Desktop, mobile, Cloudflare Workers and Windows still refuse such code.

## 0.26.0

### Minor Changes

- c8664ab: New command `fyrqo packages`: checks which npm packages of the app compile to Rust, says why the others stay JavaScript, and writes the result to `fyrqo.packages.json`, a sorted file made to be committed. `--check` fails in CI when it is out of date. This is a report: builds do not use it yet.
- 5800ffb: Rust builds compile modules that pass on what others export: `export { a } from './a.ts'`, `export * from './a.ts'`, and an imported name exported again, also of `fyrqo` and its areas. Before, an `index.ts` like that stopped the build. Route files, `src/hooks.ts`, channels and jobs still declare their exports themselves.

### Patch Changes

- 4287955: Rust builds: `Array(n)`, `structuredClone()` and `setTimeout()` in compiled code now say what to write instead. Before, the message was about something else. The guide has a new page, "What compiles to Rust", made from the list the compiler itself uses.

## 0.25.2

### Patch Changes

- b90db91: A value that JSON has no form for is no longer lost on its way to a Rust function, and the Rust build says more clearly what is wrong.
  
  Changes (Rust): a call of a `#[fyrqo::export]` or `#[fyrqo::api]` function with a `Map`, a `Set`, a `File`, an `Error`, a function, `NaN` or `Infinity` in its arguments fails with a `TypeError` that names the function, the argument and the member, on both runtimes. Such a value arrived as `{}` or `null`, without a word. So does data that is nested deeper than 100 levels. A member that is a function or `undefined` is left out as before.
  
  **What to do:** pass plain data, for example `[...map]`, `await file.text()` or `Number.isFinite(n) ? n : null`. Rust code that calls `fyrqo::bridge::call_export` or `fyrqo::endpoint::call` itself, which only the generated code does, gives the name of the function first.
  
  Changes (Rust): the build warns about each written `any` in the code it compiles to Rust, with file, line and column, and goes on. An import that it cannot follow (a JavaScript file, a path alias, a file with another ending) is told with its cause and what to write instead.
  
  Changes (Servers): `fyrqo start` stops with a message when a service was built for a runtime that this version of Fyrqo does not know. It started it as a JavaScript server.
  
  Link preview images (`og`) work with `@fontsource/inter` 6, which has WOFF2 files alone: the build said that the package was not installed. `og.fonts` takes WOFF2 files too.
  
  Changes (Apps): the service worker, `/sw.js` in the `client code`, has other short names for its variables. It does the same and is as large as before. From now on only the version of its caches changes in it when your pages or scripts change.

## 0.25.1

### Patch Changes

- f13f59d: Changes (Requests): `fetchPublic` and `fyrqo::fetch::fetch_public` refuse `168.63.129.16` too, the address at which Azure's machines reach Azure's own services. It is no private address by its number.
  
  **What to do:** nothing. A server on Azure that has to call that address itself uses `fetch`.
- ece47f0: Changes (Rust):
  
  - An address that ends in a dot segment after an empty one (`//.`) has the same path in Rust as in TypeScript and browsers.
  - A request whose chunked body is malformed gets a 400 on the Rust server, as on Bun and Node. It got a 499.
- cba1598: A custom element whose script does not arrive is asked for once more after a pause, so one lost request no longer leaves it dead until a reload.
  
  Changes (Pages): the loader in the page, `<script…>`, has other short names for its variables. It does the same and is as large as before.
  
  Changes (Pages): so do other scripts, and an app loads other `client code` than before, `at most 0.1 KB more`.
- 45d71b1: Changes (Requests): an `error()` with a status that no answer can have, below 200 or above 599, is answered like any other mistake in the code, the same on both runtimes: status 500 with "Something went wrong", a `RangeError` in the log and in `handleError`. The Rust server answered `fyrqo::error(99, …)` with 400 and sent 600 to 999 as they are. The TypeScript servers sent a bare HTML page, also to a client that asked for JSON, and did not call `handleError`. The same holds for a channel's `join`, and the message names the number that the code gave, also one below 0 or above 65535.
  
  Changes (Requests): `error(204)`, `error(205)` and `error(304)` are answers with that status and without a body on every server. On Node and Deno they were a 500 with a bare HTML page, on Bun and the Rust server the answer still had a `Content-Type`.
- 11e5d46: Changes (Requests): `fetchPublic` fails at once with `TypeError: fetch failed` when the other side answers with status 101, a switch to another protocol that nobody asked for. The TypeScript servers waited until `server.fetch.timeoutMs` was over, and on Bun a 101 without the headers of a switch was an answer. On the Rust server `fetchPublic` and `fetch` gave an answer with status 101, and they fail now too.
- 8a8c862: Changes (Requests): `fetchPublic` refuses port 0, as in `http://example.com:0/`, with `TypeError: fetch failed`, and looks up no name for it. The TypeScript servers asked port 80 or 443 in its place.
- 205b384: Changes (Hosts): on Netlify the `Netlify-Vary` header names each parameter of `revalidate.query` once. A name that the list has twice, or the language parameter of `i18n.routing: 'query'` that the list has too, was in it twice.
- 44a2b87: Changes (Pages):
  
  - `fyrqo dev` follows `css.split`: a page loads the stylesheets that the build gives it, also after a client navigation. It loaded the CSS of the whole app, so a page that misses its stylesheet looked right until it was built.
  - With `css.split`, the build warns about a prerendered page that uses a class whose rules are bundled for other routes only. It names the class, the stylesheet, the component and the page. `css.missing: 'error'` stops the build, and `false` turns the check off.
- d3e8186: Changes (Requests): a `TRACE`, `TRACK` or `CONNECT` request gets a 405 from the TypeScript servers on Bun and Deno and from the Rust server, as on Node, and the app is not asked. Nor is it for a method in lowercase (`get`): that is a 501 on Bun 1.5, on Deno and from the Rust server, a 400 on Node, and Bun 1.4 closes the connection. On Deno such a request was a 500 behind a trusted proxy that names another host or `https`.
- b1302b7: Changes (Servers): on Bun, Node and Deno, a request whose client has reset the connection before the server looks at it does not run any more. The server can't tell its address then, so `ctx.platform.clientAddress` was `undefined` (`0.0.0.0` on Deno), and rate limits and audit events did not know whose it was. The access log has such a request with the status 499. The Rust server knows the address from the start, and runs the request as before.
  
  **What to do:** nothing in most apps. A client that sends a request and does not wait for the answer must close its connection in the normal way, not reset it.
- 1fba9cc: Changes (Servers): a TypeScript server with several workers that is stopped while they still start ends at once with exit code 0, as for any other stop. Now and then it waited until `server.shutdown.timeout` was over and ended with code 13 on Node, or it ended with code 1 and "a worker stopped (SIGTERM) before the server listened". A worker that a signal ends by itself during the start is replaced when another worker listens within a quarter of a second. When none does, the start still ends with code 1.
  
  Changes (Servers): a TypeScript server with several workers goes on when a worker ends in the moment in which it opens its port. Such an end could stop the whole server, with "write EPIPE" in the log and exit code 1.

## 0.25.0

### Minor Changes

- ce71bfe: End all sessions of a person. `await ctx.session.regenerate({ owner: user.id })` at the sign-in says whose session it is. Then `ctx.session.destroy({ everywhere: true })` signs out on every device, `await ctx.session.regenerate({ others: 'end' })` keeps only this session after a new password, and `await endSessions(ctx, user.id)` works from an action, a webhook or a job. A request that is still running does not bring an ended session back. It works with sessions in the cookie, in `ctx.kv` and in a store of your own, on both runtimes, and needs a stored `data.kv`: with one in memory it is an error outside development. A session without an owner costs nothing more, and its cookie is the same.
  
  Changes (Rust): `fyrqo::data::Named` can't be written as a literal any more.
  
  **What to do:** in Rust, make it with `Named::default()` and set `kvs` and `dbs`. Nothing else changes for an app that names no owner.
- 02983c9: `revalidate` takes `query`: the query parameters that make a cached copy of their own. With `{ after: 300, query: ['page', 'sort'] }`, `/news?page=2&utm_source=mail` gets the copy of `/news?page=2`, in whatever order the visitor sent them. The render for the cache sees these parameters alone in `ctx.url` and `ctx.search`. `query: []` keeps one copy. Without `query` each query string has its own copy, as before. Both runtimes. On Netlify and in Vercel's `isr.pages` the CDN counts the same parameters.
- 8d9979f: Send to a channel from anywhere on the server, and end connections. Loaders, actions, endpoints, hooks and jobs have `ctx.channels`, typed by the contracts of `src/channels`: `ctx.channels.orders.to('user:1').emit('status', { state: 'shipped' })` and `ctx.channels.orders.broadcast(…)`. `ctx.channels.orders.to(room).close(error(401, 'Signed out'))`, and in a handler `conn.close(…)` and `conn.to(room).close(…)`, end connections with a reason: `onError` gets it, `state` is `closed`, and the client does not reconnect by itself. Messages and closes reach other instances through `drivers.pubsub` and Durable Objects, as `conn.to(room)` does, and TypeScript and Rust servers do the same. In Rust: `ctx.channel("orders")?.to(&room)?.emit(&event, &data)`.
- 8a0c79c: Changes (Rust): a `#[fyrqo::api]` function whose first parameter is `ctx: &fyrqo::Ctx` gets the request that it answers, on both servers: its headers, cookies, session, path, parameters and `ctx.locals` from your hooks. What it sets there is the request's too. Behind the TypeScript server the request is a copy: what cannot be copied, such as `ctx.db`, is an error that says so.
  
  Changes (Rust): `Err(fyrqo::error(404, "No such item"))` and `Err(fyrqo::redirect("/login", 303))` of such a function are the answer. Any other error stays a 500 whose text is for the log.
  
  Changes (Rust): `#[fyrqo::api(POST, "/items", status = 201)]` sets the status of a success, 200 to 204, also in the OpenAPI document and in the types of the client.
  
  Changes (Rust): on the Rust server, `ctx.request.text()`, `json()` and `formData()` in the handler of a `route()` that has a `body` are an error, as they always were on the TypeScript server: `route()` has read the body. Before, they gave an empty one there. Use `input.body`.
  
  **What to do:** if a `#[fyrqo::api]` function gives a `fyrqo::Error` that a visitor should not see, give `fyrqo::other("…")` instead of `fyrqo::error(…)`: until now, every error of such a function was a 500 without its text.
- a66f43e: Changes (Requests): `fetchPublic(url, init)` from `fyrqo/server` is `fetch` for an address that a visitor typed, such as a link to preview or a webhook to call. It reaches public addresses only, on both servers: a name is looked up once, refused when any of its addresses is private, loopback, link-local, shared or reserved, and the connection goes to an address that was checked. Each redirect is checked the same way. The limits of `server.fetch` hold.
  
  Changes (Rust): `fyrqo::fetch::fetch_public` is the same for Rust code. A host with its own `Platform` implements `Platform::fetch_public`; until then such a call is refused.
  
  **What to do:** where your server calls an address that came from a visitor, use `fetchPublic` in place of `fetch`. Vercel's Edge runtime and Deno before 2.9 refuse every call of it.
- 70ac743: Changes (Data): a channel can limit its visitors. `export const rateLimit = { limit: 30, window: 10 }` in `src/channels/chat.ts` allows one visitor 30 messages in 10 seconds, and `export const connections = { limit: 5 }` five open connections at once. `key` is `'ip'` (default), `'session'` or `'global'`. A message past the limit does not reach its handler: the call rejects, or `onError` gets, a 429 with `retryAfter`. A connection past the limit is refused with 429 and `Retry-After`, and the client tries again. Each server process counts for itself, and on Cloudflare Workers each room. TypeScript and Rust servers do the same.
  
  **What to do:** nothing, unless a channel already exports something named `rateLimit` or `connections` that is no function. It was ignored. Now it is a limit, and one that has not this form, such as `export const connections = new Map()`, stops the start of the server. Rename it, or do not export it.
- 9a8b74d: Changes (Servers): `server.limits.requests` is the number of requests that run at once, in each TypeScript worker or in
  the Rust server. More wait in `server.queue`, and past that they get the busy 503. Health checks are answered at once. The
  default is no limit.
  
  Changes (Servers): `server.limits.connections` is the number of connections open at once, on Node and the Rust server.
  One more closes the connection that was idle for the longest, and gets a 503 when none is idle. With it the default of
  `keepAliveTimeout` is 75 seconds, longer than proxies keep their connections, and not 5.
  
  Changes (Servers): a visitor who leaves while the request waits in `server.queue` makes room for the next one, and on the
  TypeScript server nothing runs for them any more. (On Deno and the Rust server a visitor who leaves in the middle of an
  upload is only missed when the app reads it.) Who still waits when the time of a stop is over gets a 503 and not a
  connection that breaks.
- 1602691: `ctx.path` is the path that Fyrqo finds a route by, the same for each address of a page. It has the source language's names, no language prefix, no slash at the end and no needless escapes: `/es/precios`, `/%70ricing` and `/pricing` give `/pricing`. Hooks, guards, loaders, actions, endpoints and the `before` hooks of a channel have it, on both runtimes. `ctx.url` stays the address that was asked for, with its language and its names. In tests, `createContext({ url, path })` sets it.
  
  Changes (Requests): `path` is a name of `ctx` now, so a plugin whose `derive` returns `path` fails with `which ctx already has`.
  
  **What to do:** give that value another name. A test that writes a `RequestContext` by hand needs a `path` too, `createContext()` has one.
- 9a1b8ba: A Rust build stops when a plugin with a `before` has no Rust half: the Rust server would let through what the plugin refuses. Until now it warned. Write the half, or say `rust: false` in the plugin when the app is safe without it (`{ ...plugin, rust: false }` in `plugins` for one that is not yours). The build then goes on and warns. Plugins without a `before` are a warning, as before.
- 86fb922: Changes (Servers): `export const ready` in `src/hooks.ts` is asked by the readiness check, on the TypeScript and the
  Rust server. While it throws, or takes longer than `server.health.timeout` (3 seconds), `/_fyrqo/ready` answers 503 and
  no traffic comes. The reason is in the log. Without `ready` nothing changes.
  
  Changes (Servers): the metrics have the background jobs: how many wait, the dead letters, each run by job and result,
  how long runs take and when a job last succeeded. The telemetry sends them too.
  **What to do:** a `JobQueue` of your own can add the optional method `counts(now)`, for the two numbers of the queue.

### Patch Changes

- 9a4157c: In the browser, `<ErrorBoundary>` also takes the error of an expression, a condition or a `<Show>` that stands beside another child (`<ErrorBoundary><p>…</p>{total()}</ErrorBoundary>`), on the first render and on each later update. Until now the error left the boundary, and the visitor saw an empty or old part of the page instead of the fallback. An expression beside others is also run again only when a signal of its own changes.
  
  Changes (Pages): an app with islands loads other `client code` for it, `at most 0.1 KB more` with Brotli.
  
  Changes (Pages): the small `<script…>` in a page that starts its islands does what it did, with other names for some of its variables.
- 8feb46c: Changes (Rust): a prop whose name starts with `on` but holds data, such as `onSale={untrack(() => props.sale)}`, reaches its component on the Rust server when its value comes from a call that takes a function. It was missing there, and only there. Where portable code can't make the value (`onSale={pick(rows, isNew)}` passes a function on), the build says so as for every other prop: it stops, or names the island whose HTML only the browser makes.
  
  **What to do:** when the build names such a line, compute the value with an array method in the page, `rows.find((row) => row.new)`. Event handlers are left out of the server's HTML as before.
- f81b123: Changes (Hosts): on Cloudflare Workers, a request that repeats an `Idempotency-Key` while the first one still runs leaves no "A promise was resolved or rejected from a different request context" warning in the log any more. It gets its `409` at once, as before.
- ea33c2d: Changes (Build): the warning that everything a loader returns is in the page's HTML also comes when the page gives its props to an island in another way than exporting it: `<AccountPage {...props} />`, or `export default withAuth(AccountPage)`. As before it is about components that only a hook with state makes an island.
  
  **What to do:** return only what the page shows, pass the component only what it needs, or add `'use island'` to it if this is meant.
  
  Changes (Build): the warning about path checks with `api.version` also counts a folder for every version (`src/routes/[version]/admin`), whose endpoints a version header reaches at a second address too. It no longer comes for a check that names both addresses, `path.startsWith('/admin') || path.startsWith('/v1/admin')` or a list with both.
- cdd1690: Changes (Requests): a `Location` header that your code writes itself (`new Response(null, { status: 303, headers: { location: '/café' } })`) goes out with the characters outside ASCII escaped, `/caf%C3%A9`, as `redirect()` writes it and as the Rust server does. The TypeScript servers sent the letter as a single byte that browsers do not read as `é`. An address that is ASCII already is sent as it is. For letters beyond `ÿ` use `redirect()`: JavaScript refuses to make a header with them.
- 2ce8133: Changes (Rust): the Rust build warns when a function of your app reads a member that the value it is given does not have on the Rust server: `text(error)` in a `catch`, where `text` reads `error.code`, or `title(all)` in `head(all)`, where `title` reads `all.requestId`. It is `undefined` there. Until now only a member read in the `catch` or in `head` itself was checked. The build goes on, as the function may be given other values too.
  
  Changes (Rust): two of Fyrqo's attributes on one Rust function, such as two `#[fyrqo::api(…)]`, stop `fyrqo dev`, `fyrqo build`, `fyrqo sync` and `fyrqo routes` with the file, the line and what to write. `fyrqo routes` left one endpoint out, and the build ended in a compiler error about a name that is defined twice.
- ac4e5d4: Changes (Rust): on the Rust server a text that `slice` or `trim` cuts from a longer one shares its memory. A function that calls itself with `text.slice(1)` kept a copy of the text for each call.
  
  Changes (Rust): in `fyrqo::Value`, `String` and `Html` hold a `fyrqo::js::Str`, which reads as a `str`, in place of an `Arc<str>`.
  
  **What to do:** nothing in most crates, as `Value::str(…)` and `value.as_str()` are the same. Where your own Rust code takes the `Arc<str>` out of a `Value`, write `Arc::from(&**text)`.
- 2175cff: Changes (Hosts): a Worker on Cloudflare no longer carries the SQLite drivers, which cannot run there: about 2 KB less after gzip. An app with `driver: 'sqlite'` on Workers is told to use `d1` or `cloudflare-kv`, where it got "Illegal constructor".

## 0.24.1

### Patch Changes

- c080c29: A text or a comment at the end of `<body>` comes once with each page. Before, a page whose islands had started before the client router kept the first page's beside it.
  
  Changes (Pages): an app with client navigation loads other `client code` than before, `at most 0.1 KB more` with Brotli.

## 0.24.0

### Minor Changes

- a57720c: Changes (Build): `fyrqo dev` answers only for host names that it knows: `localhost`, the names below it, IP addresses, the name of your machine (also as `my-laptop.local`), the `hosts` of your services, the domains of `i18n` and its `site`. A request with another name gets a `403` that says how to allow it. This keeps other websites away from the server on your machine. The new option `dev.hosts` and the flag `--allow-host` add names.
  
  **What to do:** if you open dev through a tunnel, a proxy, a name in your hosts file or the name of a container (`http://app:3000`), add that name: `dev: { hosts: ['shop.test', '.ngrok-free.app'] }` in `fyrqo.config.ts`, or `fyrqo dev --allow-host shop.test` for one run. A dot in front takes every name below it.
- 6163209: An app can bring its own job queue: `drivers.queue` in `src/hooks.ts`, next to its other drivers.
  
  Changes (Data): `drivers` takes a `queue` too: a `JobQueue` object, or a function of the environment that makes it. It takes the place of `jobs.driver`, and the notes about jobs in memory know of it. The guide promised that for `jobs.driver` in `fyrqo.config.ts`, where an object cannot reach the built server. The config now says where it goes.

### Patch Changes

- 252209e: A `computed` that sets a signal no longer leaves a reader behind. An effect or a part of a page that reads two computeds, of which the second sets a signal that the first depends on, kept the first one's old value, also after later changes.
  
  Changes (State): two computeds that each set what the other one reads, and never agree, stop with the error `Reactive cycle` for whatever reads both: an effect, a part of a page or another computed. It names the code that reads them. Before, the reader got what they had after one round, and could miss later changes.
  
  **What to do:** let one of the two only read. A value that follows from other values needs no signal: `const total = computed(() => price.value * amount.value)`.
- 24b0a41: Changes (Servers): a Rust server that does not start says why in one plain line, such as `[fyrqo] can't listen on 0.0.0.0:3000: Address already in use`. It printed the error as Rust writes a value: `Error: Custom { kind: AddrInUse, error: "…" }`.
- 43b4c34: With client navigation, the router goes by the address that the page has now, also when your app changed it (`history.replaceState`, a filter kept with `searchParam`). A form that is answered on such a page leaves the visitor where they were, goes to the field that is wrong and adds nothing to the history. Before, the page went to its top, and Back led to the same page once more.
  
  A form can be sent from a page over plain `http` too, such as an app that a phone opens by the computer's network address. Before, nothing happened there.
- d35345d: Changes (Rust): two rare addresses are the same on the Rust server as on the TypeScript ones. `ctx.url.href` of `/search?` keeps its question mark, and `/./guide.pdf` or `/files/%2E/guide.pdf` finds the file `guide.pdf`, as it already found a page.
  
  **What to do:** if Rust code of yours writes a `fyrqo::Url { … }` out, call `fyrqo::Url::new("https", "example.com", "/search?q=1")` instead: it has one more field, which is private.
- cbed6d4: Changes (Requests): the `after` hooks that a page or an endpoint exports run on two more answers: the `400` for a search that does not match its `search` schema (with `app.invalidSearch: '400'`), and a page's `405` for a method it has no action for. The `after` hooks of its layouts and of `src/hooks.ts` had both already, and on the Rust server all of them did.
- ec1acd8: Changes (Pages): with client navigation, a form that is sent from a page opened before a deploy shows its answer, "Saved" or the field that is wrong. The answer is put in place without the scripts of the new version, and the next click loads the page. Before, the answer was dropped and the page was loaded again, so the visitor saw an empty form and sent it once more. Only when the page has other security policies in the new version does the browser still load it.
- e4d9bd9: An answer to a `GET` that is one visitor's says so, on both servers, so that no CDN and no service worker keeps it for the next visitor. It is one visitor's when it read their session or a cookie they sent, when it sets a cookie, or when it is behind a `guard` and the request has a cookie or an `Authorization` header.
  
  Changes (Requests): such a page goes out with `Cache-Control: private, no-cache` where nothing else sets that header. It said `no-cache` alone.
  
  **What to do:** for an answer that everybody may have although it looks at the session or has a guard, say so in the route: `export const cache = 'public, no-cache'`. In an app whose hooks read the session on every request, this counts for every page of a signed-in visitor. A page without a guard that knows its visitor from `ctx.request.headers`, itself or by a hook, has to say `export const cache = 'private, no-cache'`.
  
  Changes (Requests): such an answer of an endpoint has `Cache-Control: private` where nothing else sets that header. It had none.
  
  Changes (Requests): every answer that ended the session or gave it a new id has the header `x-fyrqo-nav: session`. Only answers to the client router had it.
- b2e7f44: Changes (Servers): with `server.tls.http3`, a stop of the Rust server waits until its HTTP/3 clients have the whole of their answers. An answer whose last part was still on its way was cut off. When `server.shutdown.timeout` is over, the clients that still wait are told that the server ends, instead of waiting for their own timeout.
  
  Changes (Servers): an HTTP/3 answer has no `Connection` header any more. A 413 had one, and so had each answer during a stop. Browsers may refuse such an answer and show a network error.
- 5e8198e: Changes (API): a call of the typed client with `retry: backoff()` is tried again when the connection fails or the `timeout` ends in the middle of the answer. Until now it failed at once when the headers had come. As before, that goes for methods that are safe to send again and for calls with an `Idempotency-Key`. A `retry` of your own is asked about such an answer too: it gets the 2xx `response` and the `error`.
- 3ab70b1: An async component can show what still waits itself.
  
  Changes (Pages): on the TypeScript servers, another async component, a promise, an `<Await>` or a `<Suspense>` in what an async component returns showed nothing, or its fallback for good. The same held for a page inside an `async` layout, and for what an async component drew before its first `await`. They are shown now, and a `<Suspense>` there streams, as on the Rust server.
  
  Changes (Pages): contexts hold after an `await` in an async component. `useContext` read the default there.
  
  Changes (Pages): an `async` page or layout is called once for each request. It ran again each time something else on the page had arrived.
- b594881: What a visitor types before an island is ready stays where they typed it. Text in the middle of a field no longer moves to its end as the island starts, and an input method for Japanese, Chinese or Korean keeps what it works on.
  
  Changes (Pages): while a press on an island waits for its code, `<fyrqo-island>` has `aria-busy="true"`. If the code cannot be loaded, or has not come after 5 seconds, the browser sends the form that the press was meant for by itself, as it does without JavaScript. Before, nothing told the visitor to wait, and the press was lost.
  
  **What to do:**
  
  - Give each form in an island `method="post"` or an `action` with a path, such as `/search`. The browser sends only those. It leaves a form with `action="#"` to your code.
  - Style `fyrqo-island[aria-busy]`, for example with a paler button, so that visitors on a slow connection see that their press counts.
  - If your own code sets `aria-busy` on `<fyrqo-island>`, use a class or an attribute of your own instead.
  
  Changes (Pages): a form is sent once, however often its button is pressed before the island is ready. Before, each of the presses sent it as soon as the code was there. A button outside of the island that sends the form (`form="…"`) comes with it: its `name`, its `value` and its `formaction`.
  
  **What to do:** give `type="button"` to a button inside a form that does something else, such as `+`. Each press on it counts then.
  
  Changes (Pages): what was typed in a field before its island was ready is told as one `input` event for the field, with all of the text. If the visitor has left the field, a `change` follows. Before, there was one `input` event for each letter. A handler that reads `event.currentTarget.value` does the same as before.
  
  Changes (Pages): the `url` of a page, a layout or an error page that is an island is a `URL` in the browser too, and so is a prop named `url` that you pass on, `<Nav url={url} />`. Before, the browser got the address as text, so `url.searchParams` stopped the island there.
  
  **What to do:** remove `new URL(url)` in islands if you like; it still works. An island that used `url` as text in the browser, as in `url.startsWith('/')`, reads `url.pathname` or `url.href` now. The type said `URL` before, too.
  
  Changes (Pages): in the HTML, such an island has one more attribute, `data-u="1"`.
  
  The loader that wakes islands grows by 0.1 KB (Brotli). It is inline in each page that has one, as before.
  
  `fyrqo dev` warns when an island gets a promise, a `Map`, a `Set` or a `URL`, also inside of an object or a list: they reach the browser as `{}` or as text.
- d611b65: Changes (Build): the bill of materials (`fyrqo build --sbom`) lists every package whose code is in the server, or copied next to it, as `required`, with the property `fyrqo:bundle` = `server`. Before, one from `devDependencies` was `excluded`, and scanners pass over those. A workspace package without a version is listed too, with `0.0.0` and no package URL, and so are the packages that only it needs. Before, they were missing.
- f1a0bf9: An `<ErrorBoundary>` around a `<Suspense>` shows its fallback when the slow data fails.
  
  Changes (Pages): when a region that streams fails or passes `renderTimeout`, it is replaced by what the nearest `<ErrorBoundary>` around it shows, on both servers. Only a boundary inside the region was asked, so "Loading…" stayed on the page. As with every error that a boundary shows, the log and `handleError` do not hear of it. Without a boundary the region still keeps its fallback.
  
  Changes (Pages): on the TypeScript server, `useContext` gives a region that streams the value that provide() set around it. It gave the default.
  
  Changes (Rust): on the Rust server, a region that passes `renderTimeout` is reported in the log and to `handleError`, as on the TypeScript server.
- 40bf62f: `handleError` hears of an endpoint's own stream that breaks half-way.
  
  Changes (Servers): when the stream that an endpoint answers with fails after its first part (a CSV export whose database goes away), the error is in the log with the request's id, and `handleError` gets it once, with `where: 'stream'` and the status that has gone out. The visitor has half of a file, as before: the connection is closed. Node and the Rust server wrote nothing at all, Bun and Deno printed the error without its request, and no server told `handleError`. A visitor who leaves early is no failure and is not reported.
  
  Changes (Rust): over HTTP/3, an answer whose stream fails is cut, as over HTTP/1.1 and HTTP/2. It ended like a whole one, so a browser kept half of a file and said nothing.
- cdfa9ae: With a Bun older than 1.4.5, `fyrqo` and `bun create fyrqo` say so in one line and name `bun upgrade`. Before, the app was created, and each command in it stopped at a syntax error inside Fyrqo.
  
  The commands print no colours when `NO_COLOR` is set.
- 293fa31: Health checks are answered while a server with fewer workers than cores has more requests than it can serve.
  
  Changes (Servers): on a machine with more cores than `server.workers`, as with `FYRQO_WORKERS=1` on a Kubernetes node without a CPU limit, `server.reserve` never acted. A health check waited behind all the other requests, more than a second beside 60 visitors who ask one worker for pages of 25 ms, and Kubernetes restarted the busy pod. The server now also measures whether its workers are busy and late. When they answer nobody for more than a tenth of a second, requests start one after the other, and a health check goes before the next one: in the same case it takes 10 to 50 ms. When that is not enough, fewer requests run at once.
  
  Changes (Servers): on such a server at most `server.queue` requests (1024) wait then, and the next ones get `503` with `Retry-After`. They waited without a limit before.
- 06dd908: Changes (API): in a call with `peer()`, either side can add a track or a data channel at any time. Before, a camera that only the side with `initiator: false` turned on never reached the other one. When both sides add something in the same moment, the offer of the side with `initiator: true` goes first. The other side also leaves it the first offer of the call, for a second. The native Rust `Peer` keeps to that too: it gives no answer to an offer that crosses its own, where it failed with an error.
  
  **What to do:** give `initiator: true` to one side only, and `initiator: false` to a browser whose Rust `Peer` sends offers too.
- 4b5b7ae: Changes (Rust): a Rust build stops at a call of an `async` function that nothing waits for, such as `notify()` on a line of its own, and names the line. JavaScript goes on without such a call. The Rust server waited for it before it answered, and an error in it became the visitor's 500. `return load()` in a `try` stops too, as its `catch` would not hear of the error. The guide lists [what counts as waiting](/docs/rust-backend#portable-ts).
  
  Changes (Pages): `<Await value={load()} error={…}>` shows its `error` part on the Rust server when `load()` fails. The whole page was a 500.
  
  **What to do:** if a Rust build names such a line, write `await notify()`, or `ctx.defer(notify())` for work that goes on after the answer.
- 152bea7: Changes (Languages): the comments above the header of a `.po` file stay: who translates it, under which license. Every build that changed the file left them out.
  
  Changes (Languages): a catalog that is not UTF-8 stops the build with its name. Its accented letters were read as `�`, shown on the page and written back into the file.
  
  **What to do:** save such a catalog as UTF-8. Where a build has already written it back, take the original file again.
  
  Changes (Languages): a removed message whose old source had a context (`#~| msgctxt`) is written as gettext writes it. In a catalog that several services share, such an entry could not be read by the next build.
- 0d5d952: Changes (Servers): the Rust server takes no certificate whose key does not belong to it. When a renewal has replaced only one of the two files, the server keeps the pair it has, says so in the log, and takes the new one when both are there. A start with such a pair fails with that message. The server took the pair before, and no browser could connect. The TypeScript server on Node keeps its pair already.
  
  Changes (Servers): a self-signed certificate (`server.tls: true`) whose kept key belongs to another certificate is made again, on both servers.
- 029ee88: Changes (API): the type check compares each channel with its `contract`. `fyrqo sync`, `dev` and `build` write `.fyrqo/types/channels.ts`, where `tsc` finds a missing handler, and one that takes or replies something else. With `Conn<typeof contract>` as the type of its connection, a handler can send only the events of `server`, each with its data. `fyrqo build` names what a contract has and its channel has no function for.
  
  **What to do:** run `fyrqo sync` and then your type check. Where it finds something, correct the contract or the handler.
  
  Changes (API): `fyrqo dev` checks what a channel sends against its contract, as it checks the answers of endpoints (`api.validateResponses`). A reply that differs fails its call with a 500 that names the fields. An event that differs goes out as before, with a line in the log.
  
  A call whose input may be left out needs none in the client's types: `chat.rpc.history()`.
- f2c6d72: Changes (API): `handleError` hears of unexpected errors in a channel's functions, `join` and `leave` included, with `where: 'channel'`. Before, they were only in the log. On Cloudflare, where channels run in a Durable Object, that stays so.
  
  **What to do:** if you compare `where` with every value it can have, add `'channel'`.
- f2c6d72: Changes (API): data that a channel's contract allows to be left out may be left out. An event or a call whose schema is `.optional()` gives the handler `undefined`, and one with `.default(…)` the default. Before, the server answered such a message with a 400. Without a contract a handler gets `undefined` for data that was left out, where it got `null`.
- f2c6d72: Changes (API): the end of a channel's connection, on every host. What a client sent before it left is handled first, in its order, and then `leave` runs, once for each connection that `join` let in. Before, messages were dropped when the client left, and a visitor who left while `join` ran, or on the Rust server before their WebSocket was open, never got their `leave`.
  
  Changes (API): over SSE, the messages of one client arrive in the order it sent them, also when a network delays one of its requests. The Rust server answers such a request at once, as the others do. Before, it answered when the handler was done.
  
  On the Rust server, a slow client no longer stops its own handlers, and a ping is answered while a handler runs.
  
  On Cloudflare Durable Objects, a client that closes its WebSocket without a code is answered. Before, it waited for the answer and then got the code 1006.
  
  Changes (API): a connection may get one message larger than `realtime.maxQueuedBytes`, such as all that a board holds. Before, the server closed the connection, the client connected again, and so on for ever. When more than that waits for a client already, the next message closes the connection, and the log says so once.
  
  Changes (API): `presence()` on the Rust runtime in a Cloudflare Durable Object says who is in the room. Before, it was always empty.
- f2c6d72: Changes (API): pages of the origins in `app.trustedOrigins` can use a channel over SSE as they could over WebSocket. Its address answers them with CORS headers, with credentials, and the client sends the visitor's cookies. The `cors` rules of its path no longer count there.
- f2c6d72: Changes (API): a client whose connection the server refuses with a 4xx, such as the 401 of a hook or `join`, stops asking. `state` is `closed`, `onError` gets the problem once, and calls reject with it. When the client router has shown the next page, the client asks once more, unless `reconnect` is `false`. Before, it asked again and again for as long as the page was open.
  
  **What to do:** if your app relies on that, for example to connect after a sign-in without a change of page, call `connect()` again there.
  
  Changes (API): a client finds out by itself that its server is gone. Over WebSocket it expects an answer to each ping, over SSE a sign in twice the time of `realtime.heartbeat`, and it connects again when that is missing. A WebSocket that has not opened after 5 seconds counts as failed, and with `transport: 'auto'` the client then tries SSE, after every failed attempt and not only the first.
  
  Changes (API): the first message of an SSE connection to a channel also says how often the server gives a sign, `{"t":"hello",…,"heartbeat":25000}`. A client that you wrote yourself can leave it unread.
  
  An error that your `on`, `onState` or `onError` functions throw no longer stops the client or its other listeners. It is reported like any uncaught error.
- 7882382: A server that stops ends its channel connections first, each with the channel's `leave`.
  
  Changes (Servers): a stop closes every connection to the channels of `src/channels` at its beginning, a WebSocket with code 1001, and `leave` has run for each of them before `onStop` does. The clients reconnect to the new instance at once. Bun, Node and Deno kept them until `server.shutdown.timeout` was over and then ended before `leave` had finished, and the Rust server cut its WebSockets without a `leave`: visitors stayed in what the app stores of who is online. A server with open channels now stops as soon as its other work is done.
  
  Changes (Servers): on Node, a connection whose answer began before the stop is closed when that answer has ended. It was kept for its next request, which held up the stop.
- 5eceff4: Changes (API): on Cloudflare Workers without Durable Objects (`cloudflareAdapter({ realtime: 'isolate' })`, and Pages) channels use SSE only, on both runtimes. The TypeScript runtime accepted WebSockets there, but an event for another visitor did not arrive, and the message that sent it failed. Now it refuses a WebSocket with 426, and the client goes on over SSE by itself.
  
  **What to do:** if your app sets `transport: 'websocket'` in `connect()`, or leaves `'sse'` out of `realtime.transports`, change that or use Durable Objects. With the default transport there is nothing to do.
- b43eaf7: Channels open over WebSocket on Deno also in an app that has CORS.
  
  Changes (Hosts): on Deno, an app with `backend.cors` opens its channels over WebSocket. The server read the request once more after the upgrade, which Deno refuses, so each connection ended with an error and a client had only the transports without a socket. The answer to a WebSocket carries no CORS headers any more, from either runtime: browsers do not look at them.
- e327811: `fyrqo dev` with several named apps on one port opens a realtime channel on the first app whose route lists serve it, not on the first app of the config.
- c158fb3: Changes (Pages): what a visitor chose in a `<select value={…}>` stays when other options arrive. Before, the field went back to the `value` that was passed, if no `onChange` had taken the choice into your state. The choice holds until you pass another `value`, a handler sets the field itself, or the form is reset. Client code: 0.3 KB more (Brotli) in an island with a `<select value={…}>`.
  
  **What to do:** if a field should go back to your `value` when other options come, keep the choice in a signal with `onChange` and set that signal.
- 3015519: Changes (Servers): on Bun, the `413` for a body over `server.limits.bodyBytes` says what the limit is, as in `fyrqo dev` and on the other hosts: `{"status":413,"message":"Request body is larger than … bytes"}`. It had no body when the option was set.
- ef72881: Changes (API): the types that `fyrqo sync` writes for [another service's OpenAPI document](https://www.fyrqo.com/docs/openapi#other-services-apis) say what the client really sends. An operation that takes neither JSON nor a multipart form, such as `application/x-www-form-urlencoded`, has `body: never`, and `fyrqo sync` says how many there are. An object in the query has a name for each field (`'created[gte]'`), and a list with `explode: false` is a text (`'id,name'`). Such calls compiled before, and sent JSON, `created=[object Object]` or a parameter for each item, which the service could not read.
  
  **What to do:** run `fyrqo sync`. TypeScript names the calls. Use `fetch` for an operation with `body: never`.
  
  Changes (API): the same types accept right calls that they refused. A body that the document does not require may be left out, and a `GET` has none. The file of a form is a `Blob`, and a form that is no object with a file is a `FormData`. A required `readOnly` field is optional in what is sent, a `writeOnly` one in an answer. The answer has the type of every 2xx status, not of the first alone.
  
  Changes (API): a `$ref` to a schema that the service's document does not have is `unknown`. It was an error in the generated file, or `any` with `skipLibCheck`. And when a service can't be reached and a merge left its copy in `clients/` broken, `fyrqo sync` names that file and types the other clients. It stopped with `JSON Parse error`.
  
  Changes (API): the typed client keeps the `content-type` header that a call or the client's options give, such as `application/merge-patch+json`. It wrote `application/json` over it.
- dc19f2d: A build for a host without Bun names the code that needs it.
  
  Changes (Build): an import of `bun` or `bun:…` in server code stops the build for every host but Bun, and the message names the files that lead to it. For Node, Deno, Netlify and AWS Lambda, the build ended well before, and the server stopped as it started.
  
  **What to do:** use a module that the host has (`node:sqlite`), or `bunAdapter()`.
  
  Changes (Build): for every host but Bun, the global `Bun` in your own server code and `await import('bun:…')` are a warning. That code works in `fyrqo dev`, which runs on Bun, and fails on the host. A file that asks first (`typeof Bun !== 'undefined'`) gets no warning. See [Code that needs Bun](/docs/runtimes#code-that-needs-bun).
- 1ce6ae3: Changes (Rust): an island whose event handler is chosen or made of another function (`onClick={props.readonly ? undefined : save}`, `onClick={props.onClick ?? save}`, `onInput={debounce(save, 200)}`, `onClick={go.bind(null, 1)}`) is in the first HTML of the Rust server again. Its place was empty until the browser had started it.
  
  Changes (Rust): a text may hold the marks that turn its direction, as Arabic and Hebrew ones do in a `title`. The Rust build ended with an error in generated code. A call with several keys of a Workers KV binding, `KV.get(['a', 'b'])`, now stops the build at your line, which says what to write: one `get` for each key, in a `Promise.all`.
- 635c6b8: `fyrqo config show` and `fyrqo config diff` tell the whole of what an app has.
  
  Changes (Build): `fyrqo config show` lists the built-in plugins, and says that the project set their options. It called them defaults of the framework. Folders, names, languages and widths of images are shown as they are. `fyrqo config diff` compares the real values: where two apps have different ones that may be private, such as their security headers, it prints `differs`. Before, it left such a pair out.
- 30f59bb: `console.log` writes on the Rust server.
  
  Changes (Rust): `console.log`, `info` and `debug` in a loader, an endpoint, a hook or a job write a line to the standard output of the Rust server, and `console.warn` and `error` to its standard error. They wrote nothing, so an app's own log was empty in production. An object or a list is written as JSON, with the name and message of an error in it. An argument that Rust can't compile, such as `new Date()`, still doesn't stop the build: the line has its code in place of its value, and the build says so.
- 938846d: Changes (Pages): the type of a route's context, such as `RequestContext<'/account'>`, fits where any route's is wanted, for instance in a helper `requireUser(ctx: RequestContext)`. TypeScript refused it with `Type 'unknown' is not assignable to type '"/account"'`.
  
  Changes (Pages): TypeScript checks apps with 320 routes and more. In those, a `route()` handler and a hook that reads `ctx.route.id` were an error, `Expression produces a union type that is too complex to represent`.
- ff5e397: Changes (State): a copy that `resource` saves under a `cacheKey` is used only by the browser code that saved it. After a release that changes the code of your islands, a returning visitor starts without the old copy and gets the data from the server. Before, an island whose answer had got another shape started with the old one, and could fail on every visit. Copies that an older Fyrqo saved are not used either.
  
  **What to do:** nothing. To keep the copies over releases, give the resource a `version` of your own, and raise it when the shape of the data changes: `resource(getNews, { cacheKey: 'news', version: 1 })`.
  
  Changes (State): the storage keeps at most `maxEntries` copies of a `resource` with a `cacheKey` and a source (default 100), the newest ones. Before, a search box kept the result of every search, until the storage was full and nothing else could be saved. The names of the copies are in an entry of their own, such as `resource:search:`.
  
  **What to do:** nothing in most apps. Raise `maxEntries` if visitors need more than the last 100 results, and lower it for large answers. Client code: 0.1 KB more (Brotli) for apps that use `resource`.
- 7006db6: The cache of routes with `revalidate` lets go of pages that are gone, and refreshes only what is asked for.
  
  Changes (Servers): when the refresh behind an old copy finds a 404, a 410 or a redirect, the copy of the page or endpoint ends, and the next visitor gets that answer. The old copy was served for up to a day more, and each try was logged as an error. Any other error, such as a 503, still keeps the copy.
  
  Changes (Servers): `revalidate: { every }` refreshes a copy on its timer only when it was asked for since its last refresh. Every address ever asked for, with each query string, was rendered again on each turn. The first request after a pause gets the old copy and starts the refresh, as with `after`.
  
  **What to do:** where `every` stands for how old a page may be, also after an hour without visitors, say so with `stale`: `{ every: 60, stale: 300 }` serves no copy that is older than six minutes. Without it, that first visitor can get a copy that is up to a day old.
  
  Changes (Servers): after `revalidateTag`, the server that ran it serves no older copy with that tag from its store. A store that held more copies than `maxEntries` of the cache plugin (500) went on giving those the server had forgotten.
  
  Changes (Servers): when a route with `revalidate` gives an answer that cannot be shared (its loader sets `Cache-Control: no-store` while data is missing, say), the next answer that can be shared goes into the cache. Each visitor got a render of their own for as long as a copy is fresh, and with `tags` alone until the server was started again.
  
  Changes (Servers): the headers that a hook sets with `ctx.setHeader` are on no answer from the shared copy, as before 0.22.0 and as the guide says. `RateLimit` and `RateLimit-Policy` still are.
  
  Changes (Servers): on the TypeScript server, `ctx.request.url` in the loaders of a route with `revalidate` is the address that names the copy, as on the Rust server: with the slash at the end that `trailingSlash` gives it, and `/news` where a visitor wrote `/%6eews`. It was the address as the first visitor wrote it.
  
  Changes (Servers): when a plugin's `derive` cannot do without a visitor, the log says once for each route that it is not cached, not once for each request.
- 63f78fd: Changes (Languages): a corrected translation survives a Git merge in which the other branch removed its text. The catalog then holds the message twice, in use and as removed text (`#~`), and the next `fyrqo dev`, `fyrqo build` or `fyrqo i18n extract` wrote the old translation over the correction. Now the entry in use counts. The removed one is taken only where it holds a translation a person approved and the one in use is a draft or empty.
- f5b5405: Changes (Build): a crate in a folder that the `exclude` of a cargo workspace names is no part of the app, unless the app uses it, as for cargo itself. Its `#[fyrqo::export]` functions and endpoints were taken in, and the Rust build failed on a crate that cargo leaves out.
- c040afb: Changes (Languages): a search engine that runs scripts reads a prerendered page in the language that a server sends it at that address. Before, with `routing: 'query'` or `'none'`, the script of the page opened the file in the language of the crawler's browser, so that a page in Spanish was read in English at its own address. `i18n.crawlers` names the crawlers, as for a server.
- c7bd65a: Desktop and mobile apps with the Rust runtime have a place for their data, and run their schedules.
  
  Changes (Apps): while a Tauri app with the Rust runtime is open, its `cron` schedules, delayed jobs and retries run at their time. Schedules never ran, and the others waited until the next job was sent.
  
  Changes (Apps): `fyrqo tauri init` writes an app that keeps its databases, files and the key of `ctx.session` in the user's own folder for it, and that runs `onStop` when it closes. A relative path (`data/app.db`) started wherever the app was opened from, and a page that read `ctx.session` was a 500, because a user's computer has no `SESSION_SECRET`. The guide says [what of a session lasts in an app](/docs/apps#data-sessions-and-jobs).
  
  **What to do:** in a project that you have made before, change three places of `src-tauri/src/lib.rs`, as [the guide shows](/docs/apps#data-sessions-and-jobs).
- d0df316: Changes (Pages): an array or an object on a custom element outside an island is in the HTML as JSON text, which elements built with Lit read: `<shop-chart labels={data.months} />` shows its data without an island. Before, the value was dropped without a word.
  
  **What to do:** look at the custom elements outside your islands that get an object. Everyone can read it in the page now, so pass only the fields that the element shows.
  
  Changes (Pages): in an island, an array or an object for an attribute with a dash sets the property of a custom element: `page-sizes={[10, 20]}` sets `pageSizes`, also from `{...props}`. Before, the element did not notice it.
- a1d88f7: Client navigation brings new data to what goes on from page to page.
  
  Changes (State): with client navigation, a store in use takes what the server changed, with each page and after a form. A cart in the header shows what the action has put into it. A field that was changed in the browser keeps its value until your code calls `$commit()` or `$revert()`. Of a store with `persist`, what the device saved stays, too, unless `persist.source` says that the state is the server's. Before, a store went on with its first state until the page was loaded again.
  
  Changes (State): a page that is made for every visitor (`prerender`, `revalidate`) says nothing of a store's field that nobody filled there. The visitor's own state counts then: the copy that the browser saved, also with `persist: { source: 'server' }`, and what the store holds since the page before. Before, such a page emptied a cart that is the server's. The script with its state has a new mark: `<script type="application/json" id="fyrqo-state" data-everybody>`.
  
  Changes (State): a store with `persist: { source: 'server' }` is saved in the browser on the first visit, so a page that says nothing of it, or one without a connection, has a copy to show. Before, that was so only once something in it had changed.
  
  Changes (Data): with client navigation, the `initial` that a page gives a `resource` takes the place of older data under the same `key`. A price that was saved is the new one on the page that comes next. It is fresh for `staleTime` from when the server answered, also when that page was fetched ahead. Before, the old one stayed until its `staleTime` was over.
- 2e8ef4b: Changes (Servers): a relative `path` of a SQLite store, and the folder of `data.files`, start in the folder the server is started in, on both runtimes. Before, the build wrote the folder of the build machine into its output: a server built in one container stage and started in the next could not open its database, and a copied `dist` worked on the data of the folder it was built in. `fyrqo dev`, `fyrqo preview`, `fyrqo start` and `loadApp()` in your tests still use the app's folder. A server that begins a new, empty database or files folder says so in its log, with the whole path.
  
  **What to do:** look at the folder your service manager or container starts the server in. When it is the app's folder, nothing changes. When it is another one, such as `dist` or `/`, the server would begin with a new, empty database there. Set the working directory to the app's folder, or write absolute paths in `data`, before you start the new version. `fyrqo build` stops when it finds such data in the folder it would replace.
- f3b9762: Changes (Build): a constant with JSX in it, such as `const COLUMNS = [{ cell: (row) => <button onClick={…}>Remove</button> }]`, `const STEPS = [{ body: <p>First</p> }]` or an icon, builds again. Version 0.22.0 took each one with a capital letter for a component and stopped. A component that shows such a constant with an event handler is an island. That is so for `const columns = …` with a small first letter too, whose buttons did nothing before. The build still stops at a component that only a call or an object makes, such as `memo(() => …)`, and names it now.
  
  **What to do:** look for pages and layouts that show such a constant themselves. They are islands now, so all that their `loader` returns is in the HTML, where everyone can read it. Return only what the page shows, or move the table into a component of its own.
- f5fd049: Changes (API): `s.string().date()`, `s.string().datetime()` and the JSON Schema formats `date` and `date-time` take only a day and a time that exist, on both servers. They looked at the digits alone, so `2026-02-30` and `2026-12-14T25:61:00Z` reached the handler. A request with one gets a 400 now.
- 9ab30ee: Changes (State): a preference (`preference()`) or a store with `persist.reflect` that nothing but an event handler uses is on `<html>` from the first byte of each page, like every other one: `<html data-text-size="large">`. Before, the build did not find it, so each new page showed the default again, and on the page with the button the first click seemed to do nothing. The build warns when it cannot load the module that declares it. A preference also sets its attribute when it reads a saved choice on a page that came without it.
  
  **What to do:** nothing. If you imported the module in your root layout only to have it found, you can take that import out.
- 2cb08a9: Changes (Requests): on the Rust server, work given to `ctx.defer` counts towards `app.deferMaxTasks` only while it runs. Work that panicked was counted for good, and so was work over the limit whose visitor left. After a busy hour every answer could wait for its deferred work until the server was started again. Work over the limit also runs to its end now when the visitor leaves, as on the TypeScript runtime.
- 349b4eb: A blue-green deployment ends although visitors still hold the old release.
  
  Changes (Servers): behind the built-in proxy of a blue-green deployment, `fyrqo deploy apply` tells the old unit of `runtime.json` to stop as soon as the new release is verified. Its server sends the clients of channels away, and they connect to the new one. After `deploy.drainTimeout` the proxy closes what is left, and the deployment says how many connections that were. Before, `apply` failed when a visitor had a channel or a long stream open. Where `deploy.drainTimeout` is longer than `server.shutdown.timeout`, the unit is told later by the difference, so uploads and downloads keep their time.
  
  **What to do:** restart `fyrqo deploy proxy` with this version before the next `apply`. With `runtime.json`, let the `drain` step of your control program report `idle` for a unit that has stopped.
  
  Changes (Servers): a container of a blue-green deployment gets the time that its server needs to stop (`docker stop -t`, `podman stop -t`). Docker and Podman ended it after ten seconds, whatever `server.shutdown.timeout` said.
  
  Changes (Servers): `fyrqo deploy proxy` warns when the app has limits by address and nothing names the visitors, as they would all count as one.
- efd884a: Changes (Languages): one invalid answer of a translation provider no longer blocks its language. `fyrqo i18n translate` threw the whole batch away, ended there, and paid for the same batch at every run, also in the background (`i18n.ai.dev`) and with `--queued`. Now it saves each valid answer, asks again for the refused messages only (at most `i18n.ai.retries` times, and no longer than it helps), goes on, names what is left at the end and exits with 1. `fyrqo i18n import` and `pull` stage the valid texts of a file in the same way. An answer with more or fewer texts than its request is refused in the same way, and asked for again in requests of half the size. The dev server does not ask again for such a message until its text or the configuration changes.
  
  Changes (Languages): drafts are saved though the catalog changed while the provider worked. Each save of a source file moves references in it, and so `fyrqo dev` refused answers that were paid for, and sent the same messages again. A translation that a person wrote meanwhile stays.
- de2d275: A component in an island can return any part of an SVG drawing or of a MathML formula. `<feDropShadow>`, `<feTurbulence>`, `<set>`, `<switch>`, a link in a drawing, `<mfrac>`, `<mi>` and others were made as HTML elements there, so the browser drew nothing for them.
- 2de2ad7: An icon that an island draws with `innerHTML` is the one of its state from the start. Where the server had drawn another one with the same `<title>` (a sun, and the visitor's saved theme is dark), the island kept the server's until the next change.
- 64bf5d0: A Rust build says what an app can do whose `drivers` have a queue or a broker. It named an option that does not exist.
- b24d773: Each part of a page that waits for data shows its own.
  
  Changes (Pages): on the TypeScript servers, an `<Await>` without a `fallback`, or an async component, could show what another part of the page had loaded. It happened when it drew rows, async components or a promise in a list, and an async component or a promise came after it: the rows were that part's content. The Rust server showed the right ones.
  
  Changes (Pages): an `<ErrorBoundary>` also shows its fallback for an async component, a promise or a row right inside it that fails. On the TypeScript servers that error went past the boundary, and the visitor got the error page.
- e88f262: An `effect` in a store ends with the request whose loader, action or endpoint used the store. When it read a store that all requests share (`scope: 'app'`), that one kept it: the server's memory grew with each request, and every write ran the effects of all requests before. An endpoint that answers with anything other than JSON (a text, a file, a stream) still keeps it: end it there with the store's `$dispose()`.
- 1a92b7a: Changes (Pages): the not-found page at an address without a route registers its `elements`: those of its layouts, such as the menu of the site, and its own. They stayed plain HTML there.
- c2f25c0: Changes (Servers): in production, the log says why something failed: the `cause` of an error, its `code` and the `errors` of an `AggregateError` follow its stack. `TypeError: fetch failed` stood there alone, without the refused connection behind it.
  
  Changes (Servers): a line break or another control character in the message of an error is written out (`\n`) in the log, on both servers. A message that repeats what a visitor sent could begin a line of its own, and a program that reads the log took that line for an entry.
  
  Changes (Servers): with `logs()` in its JSON format, an unexpected error is one line `{"error":{…}}` on standard error, with the request's id, the route, the message, the stack and the causes. It was a text of many lines. On the Rust server so is an error in a channel's function, also in an app without `handleError`.
  
  **What to do:** where a program looks for `[fyrqo] route …` in the log, let it look for `{"error":` too. `logs({ format: 'text' })`, and a server without `logs()`, keep the text.
  
  Changes (Servers): the error of a refresh behind an old copy (`revalidate`) names the page without its query, on both servers: `regenerating example.com/orders failed`. What a visitor sent in the query, such as a key, stood in the log as it was.
- 1ae4ee4: Changes (API): the examples on the API page go through named schemas to the end. They had `null` in place of a schema inside another one, which the endpoint then refused when the example was sent.
- 46a4f92: A session store that fails is told like every other error: `handleError` hears of it, and a browser gets the app's error page.
  
  Changes (Requests): a request whose session cannot be read or written still answers `500`. A browser now gets the app's own `+error` page, and a client that asks for JSON gets `{"status":500,"message":"Something went wrong"}`. Before, both got a bare HTML page.
  
  Changes (Servers): `handleError` in `src/hooks.ts` is called when the session store fails, with `where: 'request'`, and the line in the log has the path and the id of the request. Before, it was not called and the log named no request.
- 84372a3: A job queue that fails for one job no longer keeps the others from running.
  
  Changes (Data): when the queue of the jobs fails for one job or one schedule, the others run, on both servers. They waited until it worked again. The Rust server also kept jobs that it had taken already, until their lease ran out. On a host without a runner, a queue that fails behind a request is told in the log, and the server goes on.
- 047a653: An `<Await>` or a `<Suspense>` whose `fallback` waits for data itself, such as an async component in it, shows its whole content once that is there. On the TypeScript servers the parts of the content that wait for data stayed what the fallback had shown in their place.
- 953d87f: Changes (Requests): `fetch` of a loader, an endpoint or a job does the same on both runtimes in more cases. A `POST`, `PUT` or `PATCH` without a body says `content-length: 0`, which some servers insist on. And the Rust server reads three kinds of compressed answers that it refused with `fetch failed`: one in several gzip parts, a `deflate` one without its usual header, and one that is filled up with zeros after its end.
  
  Changes (Requests): `fetch` on the server refuses an address with a user name or a password in it (`https://user:secret@host/`) with a `TypeError`, as the Fetch standard says, also when a redirect leads there. Bun sent them, Node refused with an error that named them, and the Rust server left them out.
  
  **What to do:** where your code calls such an address, take the two out of it and send them in the `authorization` header, whose value is `Basic ` and the Base64 of `user:secret`. Keep that finished value in the environment, `headers: { authorization: ctx.platform.env.SHOP_AUTH }`: code for the Rust server has no `btoa`.
- 9e4ebc7: A server no longer looks for a file on the disk before it answers a page or an endpoint.
  
  Changes (Servers): every request for a page or an endpoint asked the disk whether there is a file of that name, mostly twice. The servers of both runtimes now read the names in the folder of the build once, when they start. With one worker, a small JSON answer goes from 30,000 to 80,000 requests per second on Bun, from 10,000 to 14,000 on Node, and from 100,000 to 170,000 on the Rust server.
  
  Changes (Servers): a page that is written into the folder of a running build (`news.html`, asked for as `/news`), or a file without an ending, is served after a restart, no longer at once. A file that is asked for with its ending and everything under `/.well-known/` is still found at once.
- 558f308: When a list changes its order, `<For>` moves the fewest rows. If the last of 1,000 rows goes to the top, one row moves, where up to 999 did. The focus stays where it is. The rows that stay keep their animations and what their frames have loaded. In browsers with `moveBefore()`, so does the row that moves. Swapping two of 1,000 rows takes a sixth of the time. Client code: 0.2 KB more (Brotli) in an island with a `<For>`.
  
  Changes (Pages): the options of a `<select>` without a `value` go in from the first to the last, so the first one is chosen, as in a page from the server. Before, a list of options that was drawn in the browser started with its last one.
  
  **What to do:** nothing, unless your page counts on the last option. Pass its `value` then.
- dda0184: Client navigation treats the fields and dialogs of a component library (custom elements with a shadow root) as it treats the browser's own.
  
  Changes (Pages): with client navigation, a custom element in a page stays when that page is answered again: after a form that was refused, and on `refresh()`. It takes what the server changed, as one in a layout does. So a field shows its error and keeps what was typed, where it started again without it. One that cannot take the change still starts again, for example when the error comes in an attribute that is not in its `observedAttributes`.
  
  Changes (Pages): with client navigation, a field that is wrong gets the focus after its form was refused, also when its `aria-invalid="true"` is in the open shadow root of an element. Before, the focus stayed on the button.
  
  Changes (Pages): with client navigation, a dialog or a popover in the shadow root of an element closes when a form in it was taken and led back to the page, and when a link in it leads to that page. It stays open when the form was refused, and on `refresh()`.
  
  **What to do:** nothing for that. But a dialog in a shadow root has no entry in the history by itself. Call `historyLayer` as it opens, and Back closes it.
- a75c2b2: Changes (API): a query or form field that takes one value or a list, such as `s.union([s.string(), s.array(s.string())])`, is a list when it is sent more than once. Of a query only the first value arrived, and a form got a 400. The same goes for a union of objects where one branch has a list and another a single value, and for a form field whose schema has no JSON Schema (Valibot without a converter): all its values arrive.
  
  Changes (API): `s.literal(true)`, `s.literal(1)` and `s.literal(null)` match the text of a query, a form or a path. They refused every value there. In the OpenAPI document a literal has a `type` beside its `const`.
  
  Changes (API): the OpenAPI document describes a query that is a union with what every branch takes. It described the last branch only.
  
  Changes (Pages): `form.values` of a [typed form](https://www.fyrqo.com/docs/data-loading#typed-forms) also has the fields that take a list, such as a group of checkboxes, as a list of texts. They were missing, so the visitor's choices were gone after an error. The other fields are also kept when one is refused because it came twice, or because of its file.
  
  **What to do:** the type of such a field in `form.values` was `string` and is a list now. TypeScript names the places: write `form.values.tags?.includes('news')` for a checkbox.
  
  Changes (Requests): a form with an empty file picker that the schema does not name is accepted by the TypeScript server too, as by the Rust server. It answered 400.
  
  Changes (Requests): both servers read the same from a multipart form. On Rust its first field was lost when the form starts with an empty line, and a file whose name ends in `\` counted as a text field. On TypeScript a field lost the byte-order mark that it starts with, and such a file had quotes in its name.
  
  Changes (Requests): the Rust server reads a query that starts with two question marks as the TypeScript server and a browser do: in `/search??q=tea` the name is `?q`. It dropped every question mark at the start and read `q`.
- 9d2a5ab: With client navigation, the browser loads files as it does without the router.
  
  Changes (Pages): with client navigation, a file that a link leads to is loaded by the browser. It shows how far the download is, can stop it, and gives the file the name that your server sends (`filename*` too). Many files are known by their address, such as `/report.pdf`. Of any other the answer tells: it is not HTML, or it has `Content-Disposition: attachment`. The page stays on the screen meanwhile, also where there is a `+loading` page. Before, the router read the whole file first.
  
  **What to do:** nothing has to change. For a file at an address without an extension your server gets two requests, and the first one ends at the headers of its answer. With `download` on the link there is only one.
  
  Changes (Pages): with client navigation, a navigation to which no page came, such as a file or a `204`, ends with the event `fyrqo:navigate-cancel`. Before, no event came after `fyrqo:navigate-start`.
  
  Pointing at a link does not load a file any more. A posted form whose answer breaks off has `data-nav-error`, like one without an answer, also when the answer is no page.
- 50b025d: Changes (Build): `new URL('./job.ts', import.meta.url)` in browser code gives the address of a file that the build has: a worker's script with everything it imports, a `.wasm` module, a picture. Packages that load their own files this way work too. Before, the address led to a 404, and only files in `public/` could be used. A file that is not there is a warning.
- f2d7ce9: A large script no longer holds up a TypeScript server that has just started.
  
  Changes (Servers): the TypeScript servers compress a file's first copy beside the requests, as the Rust server does. On Node one large script held up every request meanwhile. Whoever asks for a file first waits one second at most for its best copy, and then gets it at the `dynamic` quality. A server that is told to stop does not finish such a copy first.
- 563cb11: Changes (Rust): when a loader of a page or its layouts fails, the Rust server answers at once, as the TypeScript server does. It waited for all of them, so a redirect in a layout's loader took as long as the slowest query of the page, and with two failures the servers could show different errors. A loader that is still at work then is dropped, as it is after a timeout.
- e7b5279: Changes (Pages): with client navigation, a form whose answer leads to an address of the app that redirects to another site (an endpoint that begins a payment, say, with any redirect status) ends at that site, as it does without JavaScript. The visitor stayed on the page of the form.
- 4e08988: Behind a proxy, the site's host name comes from `Host`, and the guide says what each proxy needs.
  
  Changes (Servers): with `server.trustProxy`, both servers take the site's host from `Host`, the header that a proxy has to set anyway. `X-Forwarded-Host` came first until now, and counts with `server.forwardedHost: true` alone.
  
  **What to do:** if your proxy changes `Host` and writes `X-Forwarded-Host` itself, set the new `server.forwardedHost: true`. Apache without `ProxyPreserveHost` and Azure Front Door do. The log says once when the two headers differ.
  
  Changes (Build): `fyrqo build` warns of `server.trustProxy: true` in an app with rate limits. With the number of your proxies in its place, a limit counts by the address that your own proxy saw.
  
  **What to do:** set the number of proxies instead. The [guide](/docs/deployment#forwarded-request-headers) has it for nginx, AWS, Cloudflare and Google Cloud.
- f84134a: `{user.value && <>{user.value.name}</>}` builds: a fragment with a single expression in it, behind an operator, stopped the build of an island with a syntax error.
- 1118fd9: With client navigation, a frame, a video or an animation goes on when the page only changes its place, in browsers that have `moveBefore()`. A shadow root that your server writes (`<template shadowrootmode>`) is that of the page that is open. Before, the one of the page before it stayed, or there was none. An element for which the server writes the same one again goes on, with its state.
- f26f556: A session that is too large for its cookie is an error, not a loss.
  
  Changes (Requests): a request that puts more into `ctx.session` than its cookie can hold fails with a `500`, on both servers, and the log names the size and the largest values. Browsers take 4,096 bytes, about 2,900 letters once encrypted, and drop a larger cookie without a word. So the answer said that all was well, and the next page showed the values from before. `fyrqo dev` warns from 3,000 bytes on.
  
  **What to do:** where a session holds what visitors type, such as a form in several steps or a `scope: 'session'` store, use `sessions({ store: 'kv' })`.
  
  Changes (Data): a session store of your own may return the very object it keeps (a `Map`). A request changes a copy of it, and `set()` gets the change once the answer is ready. The object changed at once, also when the request failed.
- 3d4ccfc: Changes (Languages): `i18n.ai.glossary` matches whole words. With `glossary: { Pro: false }` the right translation of "Profile" was refused, because it has no "Pro" in it, by `fyrqo i18n translate`, `import`, `approve` and the editor.
  
  Changes (Languages): a glossary term with a translation (`invoice: 'factura'`) refuses nothing any more, as words are inflected and move in a sentence. `fyrqo i18n review` names the term where a proposal has another word, with `--json` in the field `glossary`.
- 62622ff: Where the guide and the code said two things, both now do what the guide says.
  
  Changes (Data): a new SQLite file gets its folder, on both servers: `path: 'data/app.db'` works in a fresh checkout, where the first query failed.
  
  Changes (State): on the server, `$hydrated` of a store in IndexedDB, or behind a driver of your own, is `false`, as it is in the browser until the copy has been read. So the page arrives with what the app shows meanwhile, such as a skeleton. It arrived with the empty state, and changed when the scripts ran.
  
  Changes (Requests): `fyrqo dev` holds `server.limits.bodyBytes` (10 MB by default) as the built server does, and names the option when a body is larger. `fyrqo routes` says which `bodyLimit` of a route is above it and never counts.
  
  Changes (Requests): a JSON 404 of an address that no route has says `Cache-Control: no-store`, as the 404 page does. A cache in front of the app kept it for minutes, also for a file that the next release has.
  
  Changes (Servers): a server that is started with the variable `FYRQO_MODE` says that it is gone, and what to use now. It did nothing, without a word.
- fb3eb07: Changes (Servers): on Deno, the server's own answers to `HEAD` (a health check, an app that throws) have no body, as on the other hosts. Over HTTP/2, a client goes on with its other requests after one.
- f7c1092: Changes (Requests): the Rust server reads every line of a header that comes several times, as the TypeScript servers do. Browsers send several `Cookie` lines over HTTP/2 and HTTP/3, and a cookie on a later line was not there for a loader. The same goes for `ctx.request.headers.get(name)`, which gives all values, joined with `, `. A cookie with a letter such as `é` beside the locale's or a preference's no longer hides those two.
  
  Changes (Requests): an answer that already varies on something (`Vary: Cookie`) keeps that when CORS or compression adds a field of its own, on both runtimes and also where `Vary` has several lines. On the Rust server a shared cache could give one visitor the copy of another.
- ff238a0: Changes (Languages): the home page in the source language has an address of its own where `/` opens in the reader's language (`prefix-except-source`, the default routing): `/en`. A link that names the source language, `<a href="/" hreflang="en">` or `l('/', 'en')`, leads there, and so does `navigateLocale('en')`. Before, `/en` led to `/`, and `/` to `/es` in a browser that asks for Spanish, so its reader could open the English page only after `setLocale('en')` had written the cookie. That one still goes to `/`, and the canonical link and the sitemap still name `/`. The same holds for every page in `i18n.neutralPaths`.
  
  Changes (Languages): a language menu, and every other link to the home page that names the source language, has that address: `<a href="/en" hreflang="en"…>`. It was the address without a language. A link that names no language keeps its address.
  
  Changes (Languages): prerendering writes one more `file` with the home page in the source language, for that address: `/en.html`. So it does for each page in the list of neutral paths.
- 7e8b4a8: Changes (Hosts): the header rules a build writes for Cloudflare, Netlify and Vercel hold for an address with `+`, `&`, `@`, `$`, `=` or a bracket in both its spellings. Cloudflare sends a visitor of `/tags/c++` on to `/tags/c%2B%2B`, and the rules named only the first: such a page was sent without the `headers` and the `security` rules for its own address, and a prerendered endpoint of such a name without its type too.
- d88849d: Realtime channels on hosts that cannot keep a connection are named by the build, and refused at once.
  
  Changes (Build): `fyrqo build` with the Vercel, Netlify or AWS Lambda adapter warns of an app with `src/channels`. A function there ends with its answer, so messages never arrived, and nothing said so. The [table of hosts](/docs/realtime#where-channels-run) shows where channels run.
  
  Changes (Hosts): on AWS Lambda, opening a channel is answered with a `501` at once. Each connection used to hold the function until its timeout, and the client asked for the next one.
  
  Changes (Pages): `connect()` from `fyrqo/realtime` takes a `501` as a refusal, like most 4xx answers: `onError` hears of it, the state is `closed`, and it does not ask again.
- 1ecd450: The Rust server keeps a silent connection for all of `server.limits.keepAliveTimeout`.
  
  Changes (Rust): the server closed a connection between two requests after `headersTimeout` (30 seconds) at the latest, also when `keepAliveTimeout` was longer. So the 75 seconds that the guide gives for a load balancer that keeps its connections for 60 did not help, and now and then a visitor got a 502. Now `keepAliveTimeout` alone counts there, as on Node.
  
  Changes (Rust): `0` in `headersTimeout`, `requestTimeout` or `keepAliveTimeout` is no limit, as on Node and Bun. The Rust server took it as no time: it answered no request, refused uploads that did not arrive at once, or closed each connection after one answer.
  
  **What to do:** if your Rust server has `keepAliveTimeout: 0` so that each connection closes after its answer, set `1`.
- 9377529: An idle server has no requests in flight.
  
  Changes (Servers): `fyrqo_requests_in_flight` leaves out the scrape that reads it. An idle server said 1, and a busy one said one more than it had.
- 1d76291: Changes (Servers): the Rust server closes an HTTP/2 connection that had no request for `server.limits.keepAliveTimeout` (5 seconds), as it does over HTTP/1.1. Every open tab kept its connection for hours. A browser opens a new one with its next request.
  
  **What to do:** where a proxy in front of the Rust server speaks HTTP/2 to it, set `keepAliveTimeout` higher than the time the proxy keeps its connections.
  
  Changes (Servers): the Rust server opens as many files at once as its system lets it, as Node and Bun do. Linux gives a program 1024 at first, which was the limit on visitors at the same time. When the server can accept no more connections, the log says so and what to do, once a minute. It said nothing while new visitors waited.
- a13d9ac: An island gets what it imports from a page or a layout however the path is written: between backticks, as in ``import(`../routes/pay/+layout.tsx`)``, or in a `require()`. Before, the build took such an export out of the browser's file.
- c8157e3: Rate limits count IPv6 addresses by their network, so that a visitor with many addresses has one limit.
  
  Changes (Requests): a rate limit by address counts all IPv6 addresses with the same first 64 bits as one client, on both servers. A home or a server usually has such a network of its own. Until now each address had its own limit.
  
  **What to do:** where many people share one, set the new `ipv6Prefix` in the rule, up to `128` for each address on its own.
- 5ca9ebb: Changes (Pages): `fyrqo dev` warns when an island draws a part of a table or a select (`<tr>`, `<td>`, `<option>`). An island has an element around it, which HTML does not allow there: the browser moves the island out of the table, and it never reacted, without a word. Make the whole table the island.
- c5d45be: Changes (Languages): an island whose code arrives after the visitor has followed a link to another language starts in the language of the new page. Before, it showed its text in the source language and kept it. This happened with the client router, on slow connections above all.
  
  The router of an app without `i18n` no longer has any code for languages.
- bd48a2f: Changes (Build): with `portable: true`, `fyrqo build` on the TypeScript runtime names what a Rust server would do otherwise, as a Rust build does: each island whose HTML it would leave to the browser, with the line and what to write instead, and each argument of a `console` call that it can't compile. The guide has [a list of what is met most often](/docs/rust-backend#islands). It said that islands are never restricted.
- a99e536: A database that is away for a moment loses no job.
  
  Changes (Data): with `jobs.driver: 'database'`, a job runs once when the database fails while the server takes it or notes its end. Such a job waited for its lease and spent an attempt: it ran late or twice, and with `retry: { attempts: 1 }` it became a dead letter. The server takes the due jobs with one statement now (`UPDATE … RETURNING`), and tries again to note a run that has ended, for the last time when it stops.
  
  **What to do:** with a `Database` of your own for the jobs, let its `query` write too. One that sends `query` to a read-only copy cannot take jobs.
  
  Changes (Data): with `jobs.driver: 'database'`, a job whose payload in the table is not JSON (after a repair by hand) becomes a dead letter that says so. On the TypeScript runtime it kept the jobs next to it from running, and on the Rust runtime it ran without its payload.
  
  Changes (Data): the end of a run that reaches the queue late, or a second time, changes nothing once a later run has the job. When a database answers after more than ten seconds, the end is noted again, and the late note could end the next run too early or let it lose an attempt.
- 41f75b1: A stop keeps a second for the jobs it cuts off and for `onStop`.
  
  Changes (Data): a job that outlives `server.shutdown.timeout` goes back to the queue before the server ends, a second earlier than so far, and another instance takes it at once. With a database over a network it stayed locked for its whole `timeout` and 30 seconds more, and lost an attempt at each deployment. On the TypeScript runtime its `ctx.signal` is aborted then, and how it ends on the old server no longer counts. An error there could end the run of the other instance.
  
  Changes (Servers): requests and jobs that take longer than a stop leave `onStop` the last second of `server.shutdown.timeout`, or half of a timeout below two seconds. It had no time then, and the log said that it did not finish. A server started with `--jobs only` ends within the timeout too: `onStop` could take as much again.
- 74f9caa: `fyrqo jobs send` and `fyrqo jobs retry` only write to the queue.
  
  Changes (Data): a job that you send or retry from the terminal (`fyrqo jobs send`, `fyrqo jobs retry`) is run by a server, as the guide says. Before, the command ran it itself, along with every other job that was due, with the environment of the terminal: without the server's secrets such a run failed, and used up an attempt.
  
  **What to do:** if a script of yours sends jobs like this and no server runs them, start one with [`--jobs only`](/docs/jobs#where-jobs-run). Until then they wait in the queue.
- ab07f09: Named apps with one job database run their own jobs, also when two of them have a job of the same name.
  
  Changes (Data): two named apps with one `data.db` and `jobs.driver: 'database'`, each with a `jobs/cleanup.ts` of its own, took each other's work. A schedule ran in only one of them, and a job that one app had sent could run in the other. In the queue, the name of such a job now has the app in front (`billing/cleanup`), and so has the lock of its schedule. The TypeScript and the Rust server do the same. Nothing changes for a job that only one app has, or whose file the apps share.
  
  **What to do:** if two of your apps have one job database and a job of the same name, let the queue run empty before you update. Nobody can tell which app sent a job that waits there from before, so no app takes it, and `fyrqo jobs failed` shows its dead letters as `/cleanup`. To give what is left to one of the apps, change the name in the database: `UPDATE fyrqo_jobs SET name = 'billing/cleanup' WHERE name = 'cleanup'`. The [guide](/docs/services#shared-jobs) says when a name changes later.
- b90a642: A SQLite database that exists keeps its journal mode.
  
  Changes (Data): `ctx.db` and `ctx.kv` on SQLite give WAL mode to a file that they make, and leave the mode of every other file alone, on both runtimes. They changed it in every file they opened, for good. So a copy of `app.db` made while the server ran lacked the latest data, and a database that can only be read did not open. A file that has WAL mode already keeps it. The guide says [how to back one up](/docs/storage#the-files-of-a-sqlite-database).
  
  **What to do:** where reads of an older database should not wait for its writer, run `sqlite3 data/app.db "PRAGMA journal_mode = WAL"` once.
- 1a327bd: Changes (API): the typed client says what arrives. The data of `json()` was typed as on the server, so `createdAt: Date` compiled as a `Date` in the browser, where it is a string. Now a `Date` is a `string` in the client's types, a `Map` or a `Set` is `{}`, a function is `undefined`, and a `bigint`, which JSON cannot carry, is `never`. An `undefined` in a list, as `ids.map((id) => users.get(id))` can give, is `null` there. An answer with a schema in `route()`'s `responses` keeps the schema's type.
  
  **What to do:** where the type check now fails, the code used a value that was never there: write `new Date(order.createdAt)`.
  
  Changes (Pages): `fyrqo dev` warns of a `Date`, a `Map` or a `Set` anywhere in the props of an island, with its path (`data.rows[1].due`). It named only a `Map` or a `Set` passed directly.
- 95ffab8: Changes (Languages): a JSON catalog (`i18n.format: 'json'`) is checked when it is read. `"msgstr": "Ayuda"`, a text where the file has a list, was cut to its first letter, on the page and in the file: now it is the translation. A field of another kind, a message that stands twice and the markers of a merge conflict stop the build with the file and the entry or the line.
  
  Changes (Languages): a byte order mark at the start of a JSON catalog, of a file in `i18n.content` or of one for `fyrqo i18n import` is left out. Before, the JSON was refused, and the front matter of a Markdown file was read as a paragraph.
- c98dce1: Changes (Build): the check that stops a build with a secret in the browser's files finds more of them. It finds a private key however its line breaks are written: as line breaks, as `\n` in one line of `.env`, or as on Windows. For a variable that holds JSON, such as a service account, it also looks for each part with a name like `private_key`, `clientSecret` or `token`, unless the part is an address or nothing but words, such as `same-origin`.
  
  **What to do:** if the build stops now, take the value out of the code for browsers. Replace the key too, when a version that you published had it.
- 0ffac7a: Changes (API): over WebTransport, a channel's answers and messages to a client can be of any size, as over WebSocket. `realtime.maxMessageBytes` (64 KB) limits what a client sends. It held for the server's side too: a larger answer ended the connection, and the caller got a 503 that said "Disconnected".
- fb8ea6c: Traces reach a collector that takes small requests only.
  
  Changes (Servers): a batch of spans that the collector refuses as too large (`413`) is sent again in halves, and later batches are that small from the start. All of it was lost before, and so was every later batch of that size.
  
  Changes (Servers): in a span the path, the host and the user agent end after 512 characters. A few hundred requests with a user agent of several thousand characters filled a batch that a collector behind a proxy with a limit of 1 MB refused, together with the spans of everybody else.
- be8c8b1: Changes (Servers): on Node, a large WebSocket message takes less time: what has come of it is not copied again for each of its pieces.
- c391c44: Changes (Build): `fyrqo build` makes its output in a folder beside `dist` and puts it in its place when the whole build, with the adapter, has succeeded. A build that fails or is stopped leaves the last good one, and says so. Before, every build deleted `dist` as it began: a running server lost its scripts and styles at once, and a failed build left nothing to start. `dist` can now be a mounted volume, or a link to the folder you serve. The build needs disk space for both versions while it runs.
  
  Changes (Build): the first build after an app got `services` removes the files of the earlier build from `dist`, once each service has a build of its own in `dist/<name>/`. Before, `dist/index.js` or `dist/node` stayed there, and a server that was still started from it showed the old version after every deploy. `fyrqo add service` now says where the app is built from then on.
  
  **What to do:** start each service from its own folder, such as `dist/main/`, or with `fyrqo start main`.
  
  Changes (Hosts): in an adapter of your own, `ctx.outDir` and the other paths of the build are in that folder beside `dist`. What you log and the message of an error name the files in `dist`, but a path that you write into a file does not.
  
  **What to do:** pass such a path through `ctx.finalPath(…)`. An adapter that writes no path of the build needs no change.
- e3baf62: With client navigation, a custom element with a part that arrives later than the rest of the page (`<Suspense>`, `defer`) stays when another page opens, as every element of a layout does. Before, it started again on the first link, with everything in it.
  
  Changes (Pages): the small inline script that a streamed page starts with is another one: `<script>customElements.get("fyrqo-swap")…</script>`. A policy that Fyrqo writes has its new hash.
  
  **What to do:** when you list that hash in a policy of your own, take the new one from `dist/security/scripts.json` (the reason there is `streaming`).
- c1a1ed5: A path in the config may have any letters.
  
  Changes (Requests): `headers`, `rules`, `rateLimit`, `backend.routes` and the paths of `i18n` match a page such as `/über-uns` when they are written with its own letters. Before, only the encoded form matched (`/%C3%BCber-uns`), and a rule with other letters had no effect.
  
  **What to do:** look at the rules you have for such paths. They count now.
- 1367e5e: Changes (Languages): the links of a custom element follow the page's language, as those of `<a>` do, when its manifest is in `i18n.manifests` and declares the attribute as `href`, `action` or `formaction`, or marks it `link: true`. On an Arabic page `<x-nav-item href="/customers">` leads to `/ar/customers`. Before, it opened the page in the source language.
  
  **What to do:** nothing, unless such an attribute is no link: mark it `link: false` in the manifest, or write `data-locale="off"` on the element.
- 6b77612: Changes (Languages): a link to the API reference (`/docs/api`) keeps its address on a page in another language, and so does one to the pages below it (`/docs/api/billing`). Before, it led to `/es/docs/api`, which is a 404: the reference has one address.
- 1a34058: With `app.trailingSlash: 'always'`, the links that Fyrqo writes to your pages end with a slash too.
  
  Changes (Languages): with `app.trailingSlash: 'always'`, the canonical link, the language links and the sitemap name `/en/about/`. They named `/en/about`, which is only a redirect to it. So did the page at `/` of an export with `prefix` routing.
  
  Changes (Build): with `app.trailingSlash: 'always'`, the start page, `offline.fallback` and `offline.precache` of `pwa` name each page with its slash. Before, a page from `offline.precache` opened offline only after a first visit.
- 53b5643: Changes (Build): live updates of `fyrqo dev` keep more of what is there. An island that starts while the page is still being sent keeps its state, and one click on it counts once: before, it started a second time after an edit. A signal keeps its value itself, also the class instances in a list: before, it got a copy without their methods.
  
  Changes (Build): in `fyrqo dev`, an edit to a store, or to a file that the store imports, reloads the pages that use one. Before, they went on with the old store, without its new fields.
  
  Changes (Build): a page of `fyrqo dev` whose live connection is refused, by a proxy for example, stays open and says so once in the console. Before, it reloaded again and again.
- 7b4947f: Changes (State): on the server, a `resource()` without `initial` is `loading`, as it is in the browser until the first answer. `status` is `'loading'` and `loading` is `true` there. So `<Show when={!forecast.loading.value} fallback={<Skeleton />}>` sends the skeleton in the page's HTML. Before, `status` was `'idle'` on the server: the page came with the finished view, without its data, and changed to the skeleton as the island started. A resource with `initial`, and one whose source has nothing to fetch, are as before.
  
  **What to do:** nothing in most apps. If a page should show something else than its placeholder to search engines and without JavaScript, load the data in a `loader` and pass it as `initial`.
- 5ad72e6: Changes (Languages): `+loading` pages show in every language of an app with `i18n`. With client navigation they were missing at addresses with a language prefix (`/es/guide/more`) or a translated name, unless an island on the page used translations, and their text was always that of the source language.
- 38d44b7: Changes (Servers): on the TypeScript servers, `revalidate: { every }` can be longer than 24.8 days. Such a timer ended at once, so the page was rendered again and again without a pause.
  
  Changes (Servers): on the TypeScript servers, the `timeout` of a job can be longer than 24.8 days. Each run of such a job failed at once.
  
  Changes (State): `gcTime: Infinity` keeps what a `resource` loaded for as long as the page is open. What nothing used any more was dropped at once.
- e4b57ea: A loop of SQLite statements lets the other requests in on the TypeScript runtime.
  
  Changes (Data): on the TypeScript runtime, requests are answered while a job or a handler awaits many statements on SQLite in a loop (`ctx.db` or `ctx.kv`). Nothing else ran in that process until the loop was done, and its health checks failed.
- 68a44f2: Changes (API): a channel's client that makes many calls at once gets every answer, however large they are and however slow its network is. Until now its connection was closed when more than `realtime.maxQueuedBytes` (1 MiB) of answers waited for it. Now its next message waits while more than half of that is still to be sent to it. This holds for WebSocket, SSE and WebTransport, on both runtimes. What other visitors send to a client has the same limit as before.
- c1fe032: `draft` takes the maps and sets that a recipe makes of the draft or moves in it: `d.people = new Map([...d.people].filter(…))`, `d.picked.add(d.list[0])`, `Map.groupBy(d.list, …)`, a reordered list of maps. So does a new value that it returns, such as `draft((d) => d.filter(…))`. Before, the update worked, and the next read of the value threw `Proxy has already been revoked`. Adding a row to a list of 10,000 takes about 40% less time. Changing one entry of a map or a set of that size takes about 1 ms longer.
- 7b07f5a: A scrape of the metrics has the counts of all workers.
  
  Changes (Servers): with several TypeScript workers, the default on a machine with more than one core, `/_fyrqo/metrics` showed the counts of the one worker that a scrape happened to reach. The counters went up and down from one scrape to the next, and Prometheus counted requests that nobody had made. The main process now adds up what all workers have counted. What a worker had counted before it ended stays in the sum.
  
  Changes (Servers): the metrics and spans that a server sends to an OpenTelemetry collector carry a `service.instance.id`, on both runtimes a new random one for each process. Without it the metrics of several workers, or of several replicas, replaced each other in the collector. The server also reads `OTEL_RESOURCE_ATTRIBUTES`, for example to name the environment.
  
  **What to do:** if you send metrics to a collector, add up the series of one service in your queries: each process has its own now.
- bc9d4a2: A scheduled run that falls into a restart is made up for.
  
  Changes (Data): with `jobs.driver: 'database'`, or a queue of your own whose locks hold for all instances, a server that starts runs a job whose scheduled time came while no server was there: the latest one, once for all instances, and the log says so. A job for 2 o'clock did not run on a night when the server was restarted at that time. A schedule that is new or has changed runs at its next time, and `fyrqo dev` makes no run up.
  
  Changes (Data): when the clock of a machine is set back while the server runs, the next scheduled runs come by the new time. The server waited until the clock had reached the old time again: on a machine that started with its clock some hours ahead, no schedule ran for these hours.
- 9ba454b: Changes (Build): `fyrqo build` stops when a route file, a channel or `src/hooks.ts` exports its access check under a name that is a letter off (`gaurd`, `befor`, `middleware`), and when a file with one is not read (`+Layout.tsx`, `src/hooks.tsx`, `src/middleware.ts`). Until now it said nothing and the check never ran. It stops for a `+server.ts` without a method, a handler that returns `{ … }` instead of `json({ … })`, a `guard` that is a list, and a rule of the wrong shape, such as a `rateLimit` without `window`, which limited nothing. A server that starts checks the shapes too.
  
  **What to do:** use the name or the shape that the message gives. It names the file and the line.
  
  Changes (Build): `fyrqo build`, `fyrqo dev` and `fyrqo check` warn about other names that nothing reads: exports such as `laoder`, a layout's `rateLimit` (it goes in `rules`), route files such as `+Page.tsx` or an `about/page.tsx` that nothing imports, folders such as `:id`, and jobs and channels in a folder of their own. They also warn about `window` and `document` in code that a server runs.
  
  Changes (Build): every command stops when the config is `fyrqo.config.js`, `.mjs` or `.mts` and there is no `fyrqo.config.ts`. The options in such a file never counted.
  
  **What to do:** rename the file to `fyrqo.config.ts`.
  
  Changes (Build): `fyrqo check` goes on after a problem in the setup, such as a `.env` that git would commit, and lists the errors in the code too. It also names `.ts` files that do not compile. The MCP tool `check` finds a file by an absolute path or one that starts with `./`, and says which files it did not look at.
- 488e7f6: The Node host does what Bun and the Rust server do.
  
  Changes (Servers): on Node, `realtime.maxMessageBytes` counts for a channel's WebSocket also above 64 KB. A larger message ends the connection with code 1009, as on the Rust server, and the client tells `onError` with status 413. It connected again and said nothing.
  
  Changes (Servers): on Node and the Rust server a WebSocket whose client is out of reach is closed after about two minutes, as on Bun: a silent client gets a ping before. One on a slow network that still takes what waits for it stays connected. Before, the session of a client out of reach stayed, and stood in `presence`, until the server stopped.
  
  Changes (Servers): on Node a request with an offer of another protocol, such as `Upgrade: h2c`, gets its answer, and so do the next ones on its connection. The connection was closed without one.
  
  Changes (Servers): over HTTP/2 on Node an answer without a body ends with its headers, and an endpoint hears of a visitor who leaves before the answer (`request.signal`).
- 7057c66: An option that the built server would not get is an error in `fyrqo.config.ts`.
  
  Changes (Build): every command stops at an option that is `Infinity`, such as `server.limits.bodyBytes`, with `expected a number that JSON can hold`. In `fyrqo dev` it meant no limit, and the built server took the default (10 MB for an upload).
  
  **What to do:** write a number that is large enough for your app.
- cfa862c: Changes (Languages): where all languages share one address (`routing: 'query'` and `'none'`), a prerendered page opens in the same language after a link, after Back and after a reload. The client router now chooses as a page load does: by the address, then by the saved choice and the languages of the browser in the order of `i18n.detect`. Before, it kept the language that was on screen. A reader of English who followed a link to `/?lang=es` and went back to `/about` saw Spanish there. And on a host that serves files, a link that was followed before the page's islands had loaded opened the page in the source language.
  
  Changes (Languages): on a host that serves files, a page with languages of its own (`i18n.pages`) keeps to them when its path has letters such as `é`. The browser asked for a file in a language the page is not published in.
  
  The router of such an app is 0.8 KB larger, and `fyrqo/i18n` is a little smaller. Apps with an address for each language, or with one language, load what they loaded before.
- a304c57: Every error of an API is JSON in one shape, and what a page refuses is the app's error page.
  
  Changes (API): an error answered as JSON is an RFC 9457 problem, with the `Content-Type` `application/problem+json`. So is what the server itself refuses, which was plain text: a wrong method, a form from another site, a body over a limit, a rate limit, and an Idempotency-Key that cannot be used.
  
  **What to do:** where other code compares the content type of an error with `application/json` before it parses the body, let it accept `application/problem+json` too. Where it looks for the words of a refusal, such as `Method Not Allowed`, let it read `detail`.
  
  Changes (API): the JSON of an error has two more fields in front, `"type": "about:blank"` and `"title": "…"`, which names the status.
  
  Changes (API): the text of an error is in its `"detail": "…"`, as the RFC has it. The error that the typed client throws has that text as its message (it was HTTP 404). The field message still holds it too, for code that reads the earlier shape.
  
  Changes (Pages): in an app with pages, a browser gets the app's error page (`Content-Type: text/html`) for what the server itself refuses, also at the address of an endpoint: a wrong method, a form from another site, a body over a limit, a rate limit, and an Idempotency-Key that cannot be used. It was plain text.
  
  Changes (Pages): a request of a browser that the server refuses shows a whole page at any address (`/…`), with the status in its title: `<title>…4…</title>` for 403, 405, 413 and 429. It showed a few words.
  
  Changes (Pages): what the server says when it refuses a browser's request (Method Not Allowed, Too Many Requests) stands inside the error page, before its `</body></html>`. It was the whole answer.
  
  **What to do:** a program that looks for these words and asks as a browser does (`Accept: text/html`) sends `Accept: application/json` and reads `detail`, or goes by the status.
  
  Changes (Servers): what the server itself refuses (405, the 403 for a form from another site, 413, 429) says `Cache-Control: no-store`, so that no cache keeps it. It said nothing.
  
  Changes (Servers): the 403 for a form from another site and the 413 for a body over a limit say in `RateLimit` how much is left of the rate limit of their route, as its other answers do.
  
  Changes (Servers): the 403 for a form from another site and the 413 for a body over a limit name the rate limit of their route in `RateLimit-Policy`, as its other answers do.
  
  Changes (Servers): a compressed 429 is sent in one piece, with its `Content-Length`.
  
  Changes (Servers): a compressed 429 has no `Transfer-Encoding: chunked` any more, because its length is known.
  
  Changes (Servers): where compression is on, the page that takes the place of a few words is compressed like any other, and its `Vary: …Accept-Encoding` tells caches so. Those words were too short for it.
  
  Changes (Servers): such a page arrives with `Content-Encoding: br` where the browser takes that.
  
  Changes (API): an endpoint of the TypeScript server that returns data in place of a `Response` answers with a 500, and the log says `GET /users returned an array, not a Response. For data, return json(data).` (so does the answer in `fyrqo dev`). It was a 200 with an empty body, or an error that named neither. An app with `codecs` still returns data.
  
  Changes (Rust): on the Rust server, a body that is no JSON, where an endpoint reads it with ctx.request.json(), is refused with `Invalid JSON`, as on the TypeScript server. The words of its parser stood behind that.
  
  Changes (Requests): a page beside a `+server.ts` without a `GET` answers every `GET` and `HEAD`. Clients that do not ask for HTML by name, such as link previews, uptime checks and `curl`, got a 405.
  
  Changes (Requests): the `Allow` of a 405 names what the page at that address answers too, beside the methods of its endpoint.
  
  Changes (Servers): in an app with pages, an error answered as JSON carries `Vary: Accept`, because a browser gets the error page at the same address: a cache that keeps a 404 for a while could give the JSON to a visitor.
  
  Changes (Servers): at an address that has a page and an endpoint with a `GET`, errors carry `Vary: Accept` as every other answer there does, so a cache keeps the two apart.
- f041bb1: A text with several SQL statements is refused by SQLite on the TypeScript runtime too.
  
  Changes (Data): on the TypeScript runtime, `ctx.db.run()`, `ctx.db.query()` and `ctx.db.batch()` on SQLite throw when a text has a second statement. SQLite ran the first one only, and the call reported success. The Rust runtime threw already, and its message says the same now.
  
  **What to do:** where your code gives a schema file to `ctx.db.run()`, give each statement to `ctx.db.batch()`.
- 16a6184: Changes (Build): `fyrqo build --include <paths>` and `--exclude <paths>` choose the routes of the build. Until now a build ignored both: `fyrqo build --exclude /admin` listed `/admin`, and the built server answered it.
  
  **What to do:** if your build command has one of the two, check that the build should hold only those routes. The ones it leaves out answer 404 now.
  
  Changes (Build): a command stops at an option it does not read, and names the nearest one it does: `fyrqo build --exlude=/admin` says `did you mean --exclude?`. It also stops at an option without a value, such as `--exclude "$NOT_SET"`. Both were ignored, so a route that was to be left out was served. `--include` or `--exclude` given twice adds up, `fyrqo routes --service <name>` works as for the other commands, and `fyrqo jobs` reads options that are written with a `=`, such as `--limit=5`.
  
  **What to do:** remove the options that a command names. `fyrqo --help` lists those it reads.
- d899320: Changes (Servers): a built server, on TypeScript and on Rust, does not start with an option it does not know, or with one that has no value: `bun dist/index.js --exlude=/admin` and `--exclude "$NOT_SET"` stop with a message. Until now they were ignored, and the server answered `/admin`. `--include` or `--exclude` given twice adds up.
  
  **What to do:** if your app reads options of its own from the server's command line, put them after `--`: `bun dist/index.js --port 8080 -- --my-option`. `fyrqo start` hands on what follows a `--`, too. An option of the server after a `--` stops it. Some package managers hand on the `--` that you write for them: write `pnpm start --port 8080` in place of `pnpm start -- --port 8080`.
  
  Changes (Servers): a Rust server does not start when `PORT` is no port, as the TypeScript one. It listened on 3000 without a word, also for `8080` with a space after it, which `set PORT=8080 && app` gives on Windows: that is 8080 now. On both servers a port is written in digits, so `--port 1e3` is refused.
- e8f914b: A site's own forms and channels are no longer refused as cross-site behind a proxy that ends HTTPS, or on pages with `Referrer-Policy: no-referrer`.
  
  Changes (Requests): the check of [cross-site posts](/docs/security#cross-site-form-posts) goes by `Sec-Fetch-Site` first, on both servers, also for channels. A post that the browser calls `same-origin` passes whatever its `Origin` says, and one that it calls `cross-site` is refused unless `app.trustedOrigins` has its origin. Before, `Origin` alone decided. So `Origin: null`, and an `https` page of a server that sees `http`, got a `403`. A WebSocket needs `server.trustProxy` there as before, because Chrome does not say where it comes from. Without it, channels use their event stream.
  
  Changes (Servers): the log says once that `server.trustProxy` is missing when a page comes from `https` and the server sees `http`.
- beecdfc: Changes (Apps): with `pwa`, the pages of a signed-in visitor are not kept for offline any more, so none of them is left on the device when they have signed out. The server says `private` of a page that read the session or a cookie, set one, or is behind a guard, and the worker stores no such page. The start page and the other `precache` pages are stored as everybody gets them, without the visitor's cookies. A redirect, 401, 403, 404 or 410 takes the older copy of a page away.
  
  **What to do:** give a page that everybody may have although it looks at the session or a cookie, or has a guard, `export const cache = 'public, no-cache'`, above all the start page and the fallback. For an app whose users need their own pages on the way, set `pwa: { offline: { keepPersonalPages: true } }`, and read in the PWA guide what it risks. The pages go when the visitor signs out.
  
  Changes (Apps): the service worker stores pages and files only. A download was stored a second time in full, each one, until the next build. A picture without an extension in its address (`/api/photo/3`) is not kept either. Of the pages visited, the last 100 stay, with 25 MB together, and of the files they show as many again.
  
  **What to do:** set `offline.maxEntries` and `offline.maxBytes` for other limits.
  
  Changes (Apps): the worker (`/sw.js`) is written without its comments and with short names. With all that is new here it is 2.7 KB compressed, 0.5 KB more than before.
  
  Changes (Apps): a new version is stored completely before the one before it goes. When the connection was lost, or the server was still starting, while the new worker installed, the app was left without its start page and its offline page until the next build. Now the old version goes on with all it has, and the browser tries again later. On a full disk, what was visited with the old version makes room for the new one.
  
  Changes (Apps): in Firefox the start page of an app with languages opens offline, before a first visit too. The worker did not find its copy there and showed the fallback.
  
  Changes (Apps): with client navigation, a link to a page that is not stored shows the `fallback` page at the address that was asked for. The address changed to that of the fallback, and a reload with the network back still said that there was none.
  
  Changes (Apps): a link that is pointed at without a network, and opened when it is back, shows its page as it is now. The browser, or the client router, had made the page ahead: from the stored copy, or as the `fallback` page.
- 1bc00e9: The build and `fyrqo check` also warn about a page with `export const ssr = true` when all of its loader's data is in the HTML because the component it exports is an island of another file. Any `ssr` kept them silent; now only `ssr = false` does, which asks for that.
- ff238a0: Changes (Languages): a page whose address has a dot in its last part is a page in every language, such as `/releases/1.2` or `/blog/node.js-tips`. On a Spanish page a link to it leads to `/es/releases/1.2`. The language switch goes to the same page, and its canonical link, its `hreflang` links and the sitemap name the address of each language. Before, it was taken for a file, and all of these named the page of the source language. A link to an address that ends in an extension (`/report.pdf`: a dot, then letters and digits with at least one letter) is still left as written.
- f0c4afa: Changes (Rust): on the Rust server, a panic in one of your Rust functions or hooks is an ordinary error of its request, as on the TypeScript runtime. The visitor gets the app's error page, `after` hooks run, `handleError` is told, and the log names the route, the request and what the panic said. The answer was bare text without any of these, and the log said only that the app panicked.
  
  Changes (Rust): when a Rust plugin panics in `on_start` or `on_stop`, the log names it, and the other plugins still run their `on_stop`. They were left without it, so data that one of them held back was lost.
- 85c5d57: The build also warns about path checks in an API whose version a header may name.
  
  Changes (Build): with `api.version`, an endpoint such as `/v1/admin/users` also answers at `/admin/users`. `fyrqo dev` and `fyrqo build` print a warning when `src/hooks.ts`, or a file it imports, compares `url.pathname` with something that holds for one of the two addresses only. A `guard` in the section's `+layout` covers both, as does comparing `ctx.route.id`.
- 376d6e9: Changes (Requests): a path in `headers`, `rateLimit`, `rules` and `backend.routes` holds however a request escapes its address, on both runtimes. A rule for a folder with other letters, written like the folder (`/café`), did nothing: no limit, no headers, not even `exclude`; only `/caf%C3%A9` worked. A rule for `/users/@me` now covers `/users/%40me` as well, and one for `/api/internal` a param with an encoded or a second slash (`/api/internal%2Fx`, `/api//internal/x`), which a catch-all route may read as `internal/x`. `include` takes no such address in.
  
  **What to do:** look through these options for a path with letters outside of ASCII: it takes effect now.
  
  Changes (Hosts): the header rules and routes that the build writes for Cloudflare, Netlify and Vercel have a path with letters outside of ASCII as browsers send it: `/caf%C3%A9` for `/café`.
- 885e54f: Changes (Languages): the build warning about a hook that compares `url.pathname` also finds a table by address (`RULES[path]`, `rules.get(path)`), a `URLPattern` and `url.href.includes('/admin')`. In an app whose pages have several addresses, such a check sees only one of them.
- 0595e8e: Changes (Pages): the `Content-Security-Policy` that securityHeaders() writes allows `blob:` in `img-src`, for pictures that the page's own code makes, such as the preview of a file before its upload. Before, the browser refused them. A list of your own for pictures stays as you wrote it.
- c180cfe: Changes (Build): `fyrqo build` encodes no more pictures at once than the free memory holds, and says so when that is fewer than half of the CPU cores. In a container its limit counts. Before, a few photos straight from a camera could end the build without a message. A number that you set as `images.jobs` is used as it is. `fyrqo dev` gives the memory of a large picture back when it is encoded: before, it kept up to 1.4 GB for each worker.
  
  Changes (Build): the smaller widths of a picture in `/_fyrqo/img/…` are made from a larger one that is done already, which takes a fifth less time for a photo of 24 megapixels. So each `file` is a few bytes larger or smaller, under a new name: the first build after the update encodes all pictures again.
- 60736ba: Changes (Pages): with client navigation, the focus goes to where the reader is, as without the router. After a link to a section (`/guide#install`) it is on that section. After Back or Forward it is on what had it when the page was left. Before, it went to the heading at the top, and the next press of Tab led back up there. A heading or a section that takes no focus by itself has a `tabindex` for as long as it has the focus. Before, a heading kept its `tabindex="-1"`.
  
  **What to do:** if a section shows an outline then that you do not want, style `:focus-visible` in place of `:focus`.
  
  An area that scrolls by itself, such as the middle of an app shell, stays where it was moved to: by a link to a section, for a field that is wrong, or by your own code in `afterNavigate`. Before, it went back a moment later when a custom element was in it.
  
  Many small steps of a wheel no longer end in an error in Safari ("Attempt to use history.replaceState() more than 100 times per 10 seconds"). The place of the reader is written every 150 milliseconds at most.
- 5dc95df: `ctx.platform` has types for what Fyrqo's servers pass.
  
  Changes (Requests): `ctx.platform.clientAddress`, `ctx.platform.requestId` and `ctx.platform.trace.traceparent` need no cast in TypeScript. The guide names them, and they were type errors. Each may be `undefined`, since another host passes its own values. `createContext` of `fyrqo/test` takes any `platform`.
  
  **What to do:** `tsc` may say now that `Platform` has no properties in common with a type of yours. That is so where you hand `ctx.platform` to a function that takes `{ env?: Env }`, and have not declared `env`. Declare once [what your host passes](/docs/server-and-browser-code#environment-variables).
- f1dcf9b: Changes (Languages): the plural forms of a `.po` file from another tool are read by its `Plural-Forms` header. They were taken by their position: a Latvian file showed "3 failu" for "3 faili", and in Spanish, French, Russian, Polish and others, where gettext has fewer forms, every plural message fell back to the source language. A header that cannot be read stops the build.
  
  **What to do:** a catalog that an earlier build has already written back holds such forms in the wrong order: take the original file again.
- 8f81a66: Changes (Servers): the file of a prerendered `GET` endpoint is sent with the headers its answer had: the type, `Cache-Control` and the ones you set. An endpoint without an ending (`/api/plans`) was sent as `application/octet-stream`, so the typed client returned a `Blob` in production where development gave the data, and a browser downloaded a feed at `/feed`. Both runtimes. On hosts that send the files themselves the build writes the headers as rules, and the static adapter says which endpoints a host without such rules (GitHub Pages) can't tell the type of. The cached copy of an endpoint with `revalidate` starts with them too. Cookies, `ETag` and `Vary` are left out.
  
  Changes (Servers): a prerendered feed is sent with the `Content-Type` that its endpoint gave it, such as `application/rss+xml`. It was `application/xml`, by the ending of its file.
  
  Changes (Hosts): the `_headers` file that a build writes for Cloudflare, Netlify and static hosts has a rule for each prerendered endpoint, with its `Content-Type` and the headers you set there.
  
  Changes (Build): a Rust build renders the first copy of an endpoint with `prerender` and `revalidate` too, as a TypeScript build does: until now its first visitor waited for it. One that fails ends the build. A binary answer (a picture) with `revalidate` is no longer written into the cache's first copies, where it was kept as text and broken.
  
  Changes (Servers): a deployment that leaves a route out (`--exclude`, `FYRQO_ROUTES_EXCLUDE`) no longer sends the file of a prerendered endpoint with an ending, such as `/internal/data.json`. Pages and endpoints without an ending were left out before.
- f909d6f: Changes (Languages): Fyrqo's own servers (both runtimes) choose the language of a prerendered page whose address names none (`/` with prefix routing, and the neutral paths), as they do for a rendered one. The cookie of the reader's choice decides, then the languages of the browser, and a reader of another language is redirected (`302`) to the page in it. Everybody got the file in the source language, whatever they had chosen.
  
  **What to do:** nothing on Fyrqo's own servers. Hosts that send files before they run the app (Vercel, Netlify, Cloudflare, static hosts) still send the source's page: leave `prerender` off there for a page that should choose.
  
  Changes (Languages): the `Location` for a reader of another language at a prerendered `/` is the home page in that language, with the query kept.
  
  Changes (Languages): a prerendered page that is chosen by the reader's language names `Cookie` and `Accept-Language` in its `Vary` header, for the caches in front of the app.
  
  Changes (Languages): in an app with `neutralPaths` or `persistCountry`, a prerendered page whose address names no language is answered with `private, no-store`, as a rendered one is.
  
  Changes (Languages): a reader who is redirected from a prerendered `/` gets no `Last-Modified`. Only the file in the source language has that date.
  
  Changes (Languages): a reader who is redirected from a prerendered `/` gets no `Accept-Ranges`: there is no file to read in parts.
- b9a5fd7: Changes (Build): a prerendered page reads the address of the site in its `url` when the config names it: `i18n.site`, else `og.site`, on every adapter and both runtimes. It was always `http://localhost`, so a canonical link or a link to share made from `url` pointed there on the live site. For static sites `staticAdapter({ origin })` still comes first, and now also counts for the Rust runtime. Without such a setting nothing changes, but the build warns and names the pages whose links or tags hold `http://localhost`. An address without its protocol (`acme.dev`) ends the build with a message that says so.
  
  **What to do:** when the warning appears, set one of them, or write the address of your site in the page. Write `https://` before the address in `i18n.site`, `og.site` or `origin` where it is missing.
- 0404933: Changes (Build): preview images (`og`) show the letters of Polish, Czech, Turkish, Vietnamese, Greek, Russian and other languages that `@fontsource/inter` has files for. They were boxes, because only its file for Western Europe was read. All preview images are drawn once more. For letters that no font of the card has (Japanese, Arabic, emoji) the build now warns and names the page and the letters.
  
  **What to do:** when the warning appears, list a font with these letters in `og.fonts`.
  
  Changes (Build): several files in `og.fonts` may share a name, such as the `latin` and `cyrillic` files of one family. Only the first of them was used.
- 0ac64e5: Jobs on Cloudflare Queues keep a delay longer than 12 hours, and their `concurrency`.
  
  Changes (Hosts): with `jobs.driver: 'cloudflare-queues'`, a job sent with a `delay` of more than 12 hours runs when the delay is over. It ran after 12 hours, because Cloudflare holds a message no longer. The same is true of a retry with a longer wait.
  
  Changes (Hosts): with `jobs.driver: 'cloudflare-queues'`, one call of the consumer runs at most `concurrency` runs of a job at once. All jobs of a batch ran at the same time. When many jobs wait, Cloudflare makes several calls at once.
  
  **What to do:** for a job that must run alone, set `max_concurrency` to 1 for the consumer in your Wrangler config.
  
  Changes (Hosts): with `jobs.driver: 'cloudflare-queues'`, a job that fails for good while the database does not answer comes again, and becomes a dead letter then. On the Rust runtime it was lost, and on the TypeScript runtime the other jobs of its batch ran a second time. For that, the consumer that Fyrqo writes has `max_retries: 100`: Fyrqo counts the attempts of a job itself, and Cloudflare drops a message that has no retries left.
  
  **What to do:** if your own Wrangler config has the consumer of the jobs, set its `max_retries` to 100.
- 6762e03: Changes (Requests): `testClient(app, { followRedirects: true })` follows a redirect as a browser does. After a 307 or a 308, such as the one for an address that ends in `/`, a `POST` went out as a `GET` without its body. After any redirect the headers of the call were gone, such as `authorization`.
- 2689649: Changes (Languages): a redirect to an address of the app that `handle` in `src/hooks.ts` throws or returns stays in the reader's language, as one of a loader or a guard does: for `/es/account`, `throw redirect('/login')` leads to `/es/login`. With `query` routing it keeps `?lang=es`, and with `i18n.translatePaths` it is the translated address. Before, the visitor came to the page in the source language.
  
  **What to do:** where `handle` sends a reader to another language on purpose, name that one, `redirect('/en/about')`, or write the whole address, `redirect(new URL('/about', ctx.url).href)`. Otherwise it leads back to the language the reader comes from. Where it sends every visitor to one page, compare the route and not the address: `if (ctx.route.id !== '/login') throw redirect('/login')`. With `ctx.url.pathname`, which is `/es/login` there, a reader of Spanish still ends on the page in the source language.
- 582de31: Changes (API): the API reference page works under the `Content-Security-Policy` that securityHeaders() writes, the strict preset included. The policy did not name the page's own scripts, so the browser refused them in production: search, filters, "Try it" and the theme button did nothing, and the reports told of two unknown scripts. The policy at the page's address now has their hashes, and so has the build's inventory of scripts. The policy of every other page is as before.
- f120c0b: Changes (Languages): with `i18n.translatePaths`, `revalidatePath('/news')` also drops the copies of the page at its translated address (`/es/noticias`). Before, those stayed until `revalidate` was over, while `/news` was fresh.
  
  Changes (Languages): with `i18n.translatePaths`, a link that is written with its letters, such as `<a href="/café">`, leads to the translated address (`/es/cafeteria`), as `/caf%C3%A9` did. Before, it led to `/es/café`.
  
  Changes (Pages): `revalidatePath()` finds a page however its address is written: `/café` or `/caf%C3%A9`, `/news/a b`, and with `trailingSlash: 'always'` also `/news/`. Before, only `/caf%C3%A9`, `/news/a%20b` and `/news` dropped a copy. The others dropped nothing, and the old page stayed until `revalidate` was over.
- e9154f7: Changes (API): `throw error(404, 'No such order')` in the handler of a [unary RPC](https://www.fyrqo.com/docs/grpc#refuse-a-call) reaches the caller as `not_found` with its message. 401, 403, 404, 409 and 429 have a code each, and another status below 500 is `invalid_argument`. The caller got `internal` (HTTP 500), and the error was reported as a failure of the server.
  
  Changes (API): `call()` of a unary RPC works on Cloudflare Workers, where it threw `Invalid redirect value` before it sent anything. When the service refuses, it throws an `ApiError` with the service's `status`, `message` and `problem` (`{ code, message }`). It threw an `Error` that named the HTTP status alone.
  
  Changes (Rust): a handler of `fyrqo::rpc` can answer `Err(Fault::Refused(404, message))`, with the same codes as in TypeScript. `Fault` holds a text now, so it is no longer `Copy`.
  
  **What to do:** in Rust, clone a `Fault` that is used twice, and add `Refused` to a `match` that lists every fault.
- 1960501: A refused request does not use up its `Idempotency-Key`, and keys in memory have a limit.
  
  Changes (API): a refusal (400 to 499) is not kept for its `Idempotency-Key`, on both servers. The next request with the key runs, also a corrected one, and the typed client gets past a handler that is busy once. Before, each repeat got the same refusal for a day, and a corrected request a `422`.
  
  **What to do:** where a handler writes something and refuses afterwards, let it refuse first. A repeat runs it from the start.
  
  Changes (Data): `ctx.kv` in memory keeps the `Idempotency-Key`s of about 25,000 requests and at most 32 MB in each process, on both servers. Then it drops the oldest, and says so once in the log. There was no limit, and each new key took about 1 KB for a day.
- fa3b33e: A `mutation` that worked is never applied again over the server's answer. Before, if an earlier write was refused after the new list had arrived, the saved row was there twice. If a later write added a row in `reactive` state and the visitor typed in it, the text stays when an earlier write is refused. Client code: 0.2 KB more (Brotli) for apps that use `mutation`.
  
  Changes (State): when the server refuses a write, and something else has changed a signal since that `optimistic` changed, the resources under `invalidate` are fetched again, and the server's answer replaces what the page shows. Before, the refused change stayed on the page as if it was saved.
  
  **What to do:** give `invalidate` a list of keys (`invalidate: [['todos']]`). A function is only called after a write that worked: without a list, the refused change still stays, and `fyrqo dev` warns.
  
  Changes (State): an error thrown in `optimistic` is the error of the write, as one in the write itself: `run()` gives `undefined`, `error` has it, and what `optimistic` had changed is undone. Before, `run()` rejected and `pending` stayed `true`. A write that worked is not undone when `invalidate` throws.
  
  **What to do:** nothing, unless your code catches errors of `run()`. Read `error` instead.
- e723811: Pictures from other sites go through the image CDN of Vercel, and only those that `images.remote` names.
  
  Changes (Hosts): the Vercel adapter writes `images.remote` as the regular expressions that Vercel reads. It wrote the patterns as they stand in the config, and Vercel cannot read `/uploads/**` as an expression. A pattern stands for the whole host and the whole path. A port other than the usual one has to be in it.
  
  Changes (Hosts): the build for Vercel sets up image conversion also when only a single `<Image>` has `loader="vercel"`, or when just `images.remote` is set. Those addresses answered with a `404` unless `images.loader` was `'vercel'`.
  
  Changes (Hosts): in the `remote_images` line that the build prints for Netlify, each pattern stands for the whole host and the whole path of a picture. A port other than the usual one has to be in it.
  
  **What to do:** on Netlify, build once and put the printed `remote_images` line into your `netlify.toml`, in place of the one you have there.
- c6e99f1: Jobs that wait under a name the app no longer has are told, and do not wait for good.
  
  Changes (Data): when a job is renamed or removed while some of its jobs wait in the queue, the log says how many wait, at the start of a server and once an hour. Seven days after its time such a job becomes a dead letter: `ctx.jobs.failed()` lists it and `handleError` hears of it. They waited for good without a word.
  
  **What to do:** if two projects keep their jobs in one database, give each project a database or a schema of its own. Each of them now tells of the other's jobs that wait, and makes dead letters of those that have waited for seven days. Named apps with the same `data.db` know each other's jobs.
- 91adf0e: `handleError` hears of a job that ends its server on every attempt.
  
  Changes (Servers): `handleError` is called with `where: 'job'` for a dead letter that never came to an end too: a job that stops its server at each attempt, or one that the build does not have. Only a line in the log told of it.
- 2900f35: The AWS Lambda function reads the requests of every AWS service that sends some, and knows the visitor behind CloudFront.
  
  Changes (Hosts): on AWS Lambda, a REST API, an HTTP API with payload format 1.0 and a load balancer get the page they asked for. The function did not find the path in their events and answered every one, also `POST /login`, with the home page and a `200`. An event without a path is no request: the function answers nothing and logs it. A request whose `Host` is no host name gets a `400`, as from the other servers.
  
  Changes (Hosts): `server.trustProxy` works on AWS Lambda. Behind CloudFront, `ctx.platform.clientAddress` was the address of a CloudFront server, so all visitors who came through it shared one rate limit.
  
  **What to do:** set `server.trustProxy: 1` if CloudFront is in front of the function. The [guide](/docs/deployment#aws-lambda) has the whole setup.
- e3c50c0: Route lists cover realtime channels.
  
  Changes (API): `backend.routes` and the `routes` of a named app decide about realtime channels too, at `/_fyrqo/ch/<name>`. So do the lists a server starts with (`--include`, `--exclude`, `FYRQO_ROUTES_INCLUDE`, `FYRQO_ROUTES_EXCLUDE`). A channel they leave out isn't built, and answers 404. Before, each named app of a shared `src` served all channels. The build and `fyrqo routes` say which channels an app serves.
  
  **What to do:** in an app with channels and an `include` list, add the channels its pages use to the list: `/_fyrqo/ch/chat`, or `/_fyrqo/ch` for all of them. Do the same for a list that a server starts with. An app with only an `exclude` list goes on as before.
- c06b17c: Changes (Rust): a hook written in Rust that ends a request with `Err(fyrqo::error(401, "Sign in"))`, `Err(fyrqo::not_found())` or `Err(fyrqo::redirect("/login", 303))` gives the visitor that answer in `fyrqo dev` and on the TypeScript runtime too, as on the Rust server. They got a 500 there, and the refusal was logged as a failure.
- 411e411: Changes (Pages): with client navigation, a page whose `Content-Security-Policy` has `sandbox` is always loaded by the browser, which keeps it apart from your app. It is never put into the page that is open, whatever its HTML says.
  
  **What to do:** give HTML that visitors wrote such a policy, or an origin of its own. The storage guide shows both ("Files from visitors").
- d33a730: A store with a slow storage driver starts the write that waits as soon as the tab is hidden, not only when the page is closed. Phones often end a hidden page without another event, and the last change was lost. If the page lives on, its state is written once more after the writes that were on their way, so an older one that arrives last does not stay.
- f423cd7: The schedules of a jobs folder that several named apps share run in one app.
  
  Changes (Data): named apps with one source folder each ran every schedule in `src/jobs`, so a nightly job ran once in each app. The schedules now run in the first app of the config. Apps without a server of their own and those with `server.jobs: 'off'` are passed over. `fyrqo build`, `fyrqo dev` and `fyrqo start` say which app it is. A job that an app sends runs there as before, and apps with one database for their jobs still share the work.
  
  **What to do:** if the schedules belong to another app, for example because only that one has their database, or because you start the first app with `--jobs off`, set `server: { jobs: 'on' }` in the entry of the other one in `services`. If each app should run them, set it in each.
- d76e938: A job that is slower than its schedule does not pile up.
  
  Changes (Data): a schedule leaves a run out while the last one waits, runs or waits for its next attempt, on both servers and for all instances together. Each run was queued, so a slow job ran behind its schedule for hours, or twice at once on several workers. The log has a line with `"event":"skipped"` for each run that is left out. On Cloudflare Queues each run is queued, as before.
  
  **What to do:** set `overlap: true` in a `job()` whose every scheduled run counts.
- 1367e5e: Changes (Languages): with `i18n.routing: 'query'`, a form that sends its fields in the address (`method="get"`, or none) keeps the language of the page: it has one more, hidden field, so a search on a Spanish page asks for `/search?q=zapatos&lang=es`. Before, the browser dropped the language with the query of the form's `action`, and the results came in the language of the browser. A form that has a field of that name already, names another site in its `action` (`https://…`), or has `data-locale="off"` is left as it is.
  
  **What to do:** write `data-locale="off"` on such a form when the endpoint it calls refuses fields that it does not know, or when its `action` is an expression that leads to another site.
- 30dcb00: Changes (Pages): a `<select value={…}>` that the server renders finds an `<option>` without a `value` by its text as a browser reads it. An option whose text has `&`, `<`, `>`, a quote or an apostrophe (`Côte d'Ivoire`), or a line break, was never selected: the form showed the first option.
- 2db19e2: With `sourcemap`, the server's stack traces lead to your own files and lines.
  
  Changes (Servers): with `sourcemap`, the server file that an adapter writes has a source map. Only `dist/server/app.js` had one, which no adapter runs, so an error reporter showed no line or a wrong one. The map is next to the file for Bun, Node, Deno and Cloudflare Workers. Bun and Deno use it for their logs, Node with `--enable-source-maps`.
  
  **What to do:** if you upload source maps to an error reporter, upload this one, such as `dist/index.js.map`, instead of `dist/server/app.js.map`.
  
  Changes (Hosts): with `sourcemap`, the map of the server file for Cloudflare Pages, Vercel, Netlify and AWS Lambda is in `dist/sourcemaps/server/`. These hosts get the whole folder of a function, and the map is not for them. See [Errors](/docs/error-handling).
  
  **What to do:** if you upload source maps to an error reporter, upload the one in that folder instead of `dist/server/app.js.map`.
- f44b8ef: Changes (Build): in `fyrqo dev` with several services, one whose routes already begin with its name, such as `admin: { routes: { include: ['/admin'] } }`, is at `/admin`, as in production. Before, only `/admin/admin` led to it.
  
  Changes (Build): islands, pictures and live updates work in every service of `fyrqo dev`, also when services share their sources. Before, those of all but the first one got a 404.
  
  Services that keep their translations in one folder no longer start each other's build again without end. Each adds its texts to the shared files and leaves those of the others alone.
- 7006db6: Changes (Servers): an answer that sets the session's cookie always says `Cache-Control: private, no-store` and has no `CDN-Cache-Control`, `Cloudflare-CDN-Cache-Control` or `Surrogate-Control`, on both servers. A rule in the config's `headers` won over that.
- 7f8be38: Changes (API): a channel over WebTransport ends together with its page. When a visitor closed the tab, Chrome sometimes did not tell the server, so `leave` ran and `presence` forgot the visitor up to 30 seconds later. Now the client ends the session itself, behind the last messages of the page. A page that the Back button brings back connects again.
- d194291: A setter that a `reactive` object has from its class (`set name(value) { this.first = value }`) tells what reads the fields that it writes. It wrote past them, so the page kept the old text.
- 526036d: Changes (Pages): with client navigation, what the browser kept for a session ends with it, after `ctx.session.destroy()` and after `ctx.session.regenerate()`. The router removes the results that `resource` saved under a `cacheKey` in session and local storage. Then the browser loads the next page as a document, so the stores, the data and the pages in memory end too. Back loads the page again that was open. Before, all of it went on until the page was loaded again.
  
  **What to do:** read "Signing out" in the sessions guide. It says what is left for your app: what a store saved, results in a storage of your own, other tabs, and a sign-out by a call of your own.
  
  Changes (Requests): a request of the client router (`x-fyrqo-nav: 1`) that ended the session or gave it a new id is answered with the header `x-fyrqo-nav: session`. A redirect is a `204` with its `Location` then, on both servers. (Not a `307` or `308` after a form, which is sent again to where that leads.)
- ec5c159: A database that loses a statement does not end the jobs of a server.
  
  Changes (Data): the queue of the jobs has ten seconds for each answer, on both servers. A statement whose connection was cut without a word ended all jobs and schedules of a server until its restart, and nothing told of it. Now the log says `the queue did not answer in 10 s`, the other jobs go on, and the question is asked again. `ctx.jobs.send()` throws the same instead of waiting for good.
  
  Changes (Data): a schedule runs its job at the next look too when the database fails in the middle of queuing it. That run was lost when the database had noted who queues it, and not the job.
  
  Changes (Servers): with `health()`, the readiness check answers `503` with `{"status":"no queue"}` while the queue of the app's jobs answers nothing, and `200` when it is back. A server that is started with `--jobs off` does not ask the queue, and stays ready.
- f0ac422: Changes (Pages): an app with client navigation loads other `client code` than before, `at most 2.1 KB more` with Brotli. Most of it is in the router: what keeps the focus, the place of the reader, frames, shadow roots and what other scripts added over a change of page. The rest is in the stores.
  
  Changes (Pages): the small inline script that starts islands is another one: `<script type="module"…requestIdleCallback…</script>`. A policy that Fyrqo writes has its new hash.
  
  **What to do:** when you list that hash in a policy of your own, take the new one from `dist/security/scripts.json` (the reason there is `loader`).
  
  Changes (Build): `fyrqo build` can stop with `Size budget exceeded` and a line such as `client JS … > budget …`, where the budget was set close to the size of the app.
  
  **What to do:** raise `budgets.clientJs` in `fyrqo.config.ts` by what the message says.
- 2414a5a: Changes (Servers): on the Rust server, a request that computes for long no longer holds up the others. On a quiet server one such request could stop every answer until it was done, although all other processors were idle.
  
  Changes (Rust): a Rust function without `async` may take its time: on the Rust server other requests go on while it computes or waits for a file, also with `server.workers: 1`. As many slow calls as the server has workers stopped everything else. On the TypeScript runtime, where as many as the machine has processors held up the calls of all other Rust functions, those go on as well. In an `async` function, give such a part to `tokio::task::spawn_blocking`.
- ec4ddd0: Changes (Pages): in an island, a spread that reads reactive state follows it, on elements and on components. `<input {...field.value} />` gets the attributes, the handlers and the names that the signal has now, and `<button {...(busy.value && { disabled: true })} />` loses `disabled` again. Before, the element kept what the spread gave when it was made. Client code: 0.5 KB more (Brotli) in an island with such a spread, 0.2 KB in one with another spread.
  
  **What to do:** nothing in most apps. Where a spread must keep its first values, read them once before the JSX: `const first = field.value`, then `{...first}`.
  
  A spread of `false`, as in `{...(busy && props)}`, contributes nothing, also beside other attributes. Before, it threw there.
- 7f33f00: Changes (Data): SQLite on a Node before 22.13 fails with a message that names the version it needs. Such a Node has SQLite behind a flag or not at all, and the message was `No such built-in module: node:sqlite`.
- ac80419: SQLite keeps whole numbers whole on every runtime.
  
  Changes (Data): SQLite on Node keeps a whole number as a whole number, as on Bun and the Rust server. `4711` in a text column was "4711.0", `7 / ?` with 2 was 3.5, and a number above 2^53 could not be read. A `BigInt` that needs more than SQLite's 64 bits is an error on Bun, too, which stored another number.
  
  **What to do:** on Node, look at SQL that divides by a parameter. SQLite gives a whole number for two whole numbers, as it did on Bun: `sum(price) / ?` has no decimals any more when all prices are whole. Write `sum(price) / CAST(? AS REAL)` to keep them.
  
  Also on Node, a text column may hold values such as "4711.0" that an earlier version wrote. `UPDATE orders SET number = substr(number, 1, length(number) - 2) WHERE number LIKE '%.0'` repairs them, with your own names for `orders` and `number`. Leave out a column whose own texts end in `.0`, such as versions.
- c951005: The rules for `main` and `button` in the `src/app.css` of a new app are in `@layer base`. Your own rules and those of a design system win over them, whatever the selector. Before, the look of the starter's buttons also covered the buttons inside a design system's menus. `fyrqo add prismora` still recognizes the stylesheet of an app that an older version created.
- 7f3b504: A static export works on S3 and on GitHub Pages.
  
  Changes (Hosts): with `app.trailingSlash: 'always'`, the static adapter writes a page to `about/index.html`, where every host looks for `/about/`. It wrote `about.html`. S3 answered `/about/` with a `404`, and other hosts redirected it to `/about`.
  
  **What to do:** if a script of yours reads the exported pages by name, look for them in their folders.
  
  Changes (Hosts): the static adapter writes a `.nojekyll` file. Without it, GitHub Pages leaves out folders that begin with `_`, so an export published from a branch had no scripts, styles or pictures. The guide says [what each static host needs](/docs/deployment#what-a-static-host-has-to-do).
- 7bf13a7: A stop lets the answers that are still streamed end before `onStop` runs.
  
  Changes (Servers): `onStop` runs once a streamed answer has ended, such as a CSV export that reads its rows while it goes out. It ran as soon as the handler had returned the answer, so a database that `onStop` closes was gone in the middle of the export. Event streams (`text/event-stream`) and WebSockets may never end, and nothing waits for them.
  
  Changes (Servers): on Deno, a stop ends the event streams that are still open, and the process ends with exit code 0. It ended with 1 and an uncaught `BadResource`.
  
  Changes (Servers): a stop signal that comes while `onStart` still works ends the server at once, after the `onStop` of the plugins that have started. The Rust server waited for `onStart` to end. As the first process of a container, a server on Bun, Node or Deno did not hear the signal, and ran on until it was killed.
- f817fb8: A Rust build takes tables of any size, and `.json` files.
  
  Changes (Build): a long list or object written in your code (a price list, the towns of a country) goes into the Rust program as data, also one with constants in it (`unit: KG`). It was compiled as code: 500 rows took more than half a minute and 1.2 GB of memory, and 1,000 rows more than 3 GB. 5,000 rows take a few seconds now.
  
  Changes (Build): `import stock from './stock.json'` and `import { rows } from './stock.json'` work in a Rust build as in a TypeScript one.
- e8a6d24: A server no longer starts on an address that another server has.
  
  Changes (Servers): a server with several workers on Bun or Deno stops at its start when its port is taken, and names it, as a server with one worker does. Before, it started beside the other server, and Linux gave each of them half of the visitors. A Unix socket that another server still answers on is taken too, on every host and on the Rust server. Before, the second server removed the first one's socket file, and nobody could reach the first one any more.
  
  **What to do:** stop the old server before you start the new one on the same address. For a release without a gap, use [blue-green deployment](/docs/blue-green), or a second address and the proxy in front of your servers. If you started several servers on one port to use more cores, start one and set `server.workers`.
  
  Changes (Servers): on Deno, `server.listen` with `0.0.0.0` and `[::]` on one port opens both. Before, a server with one thread stopped with "Address already in use". A Unix socket beside a port belongs to one thread, and before, each thread took it from the others.
  
  Changes (Servers): several workers on Node keep the Unix socket that they open when a killed server left its file behind. On a busy machine, one of them could remove the new socket, and nobody could reach the server.
- 8605b33: Changes (Rust): text that a loop adds to (`for (const row of rows) csv += line(row)`) is as fast on the Rust server as in JavaScript. Every line copied all the text before it: an export of 40,000 rows took six seconds, and one of 100,000 rows did not arrive within 100.
- 9a5c1e7: Changes (Languages): where all languages share one address (`routing: 'query'` and `'none'`) and a host serves the files, the client router and the language switch check the file in the reader's language like every page they fetch. After a deploy, the browser loads the new page. Before, the router put it beside the code of the version before, and one press in a component on it counted twice. The policy that came with that file counts, no longer the one of the page in the source language. And shadow roots in the server's HTML (`<template shadowrootmode>`) are there in every language. A host that does not answer for that file no longer holds a navigation for ever: after `app.navigation.fetchTimeout` the browser loads the page.
- a75c2b2: Changes (Requests): the time to read a multipart form follows its size alone. For 8 MiB with many line breaks that is about 60 ms, down from a second.
  
  Changes (Requests): a large JSON body with very many values that a library's schema (Zod, Valibot, ArkType) refuses is answered in less time and memory: for a list with a million wrong items 16 ms and 27 MiB, down from 410 ms and 355 MiB. The answer still names a hundred wrong values in the library's words. Where that many are of the wrong type, it can leave out what only the library checks, such as a `refine`, until they are right.
- 2cdeed7: Changes (Languages): with `i18n.translatePaths`, every page has the address its catalog says. One beside a page with a parameter, such as `/products/new` beside `/products/[id]`, is at `/es/productos/nuevo`. Before, links named `/es/productos/new`, and `/es/productos/nuevo` opened the product with the id `nuevo`. The pages of a catch-all route (`/docs/[...path]`) are translated with the rest of their folder: `/es/documentos/setup`. Before, that was a 404. The addresses that links named until now still open the page.
- a83db03: Changes (State): the types of a store's `$snapshot`, `$patch` and `$subscribe` know its fields. `cart.$snapshot().items` has the type of `items` instead of `unknown`. `$patch({ itmes: [] })`, a value of another type and a computed in `$patch`, and a function's name in `$reset`, `pick`, `omit` or `handoff` are type errors; `history({ fields })` takes only fields of its store. Before, all of these compiled and did nothing at run time, or stored a wrong value. In development, `$patch` names what it can set nothing for. New types: `StoreData<T>` for a snapshot, `StorePatch<T>` for a patch.
  
  **What to do:** correct the names and values that the type check shows; casts such as `$snapshot() as CartData` can go. A field that `setup` returns through `readonly()` is not in `$patch`: change it with a function of the store, or return the signal itself. If you wrote `StoreMeta<'items' | 'open'>`, write `StoreMeta<Cart>` with the type of the fields. In a function for any store, take `store: StoreMeta`, whose `$patch` accepts any data.
- 46ced44: Changes (API): the `ctx.locals` of an endpoint has the types of what the `before` hooks of the layouts above it return, as the `ctx.locals` of a page has. The hooks ran for the endpoint before too; only their types were missing after `fyrqo sync`.
  
  Changes (API): `href()` and the typed client take a query for a page or an endpoint without a `search` schema. The type checker refused every query there.
- 09a98b2: TypeScript takes ordinary HTML that it refused: every event of its DOM library (`onEnded`, `onTimeUpdate`, `onPlay`, `onResize`, `onFullscreenChange` and 32 more), the attributes of the HTML standard that were missing (`defer`, `async`, `preload`, `size`, `srcdoc`, `closedby`, `itemscope`, `imagesrcset`, `accept-charset`, `<object data>`), `<meta property>`, `webkitdirectory`, `frameborder` of embed codes, and the elements of MathML. `on:` with the name of an event works on every element: `<div on:shop-change={…}>`.
  
  Changes (Pages): on a custom element, the value of `on:` has to be a function or `undefined`. `on:done={ready && save}` is a type error: it gives `false` while `ready` is false, and the browser throws for a handler that is `false`.
  
  **What to do:** write `on:done={ready ? save : undefined}`.
  
  Changes (Pages): the types of elements know these names, so a component whose props extend an element's cannot give one of them another type. `interface PanelProps extends Base { onResize?: (width: number) => void }` or `data?: Row[]` is a type error, with `type Base = JSX.IntrinsicElements['div']`.
  
  **What to do:** take the element's own prop out: `interface PanelProps extends Omit<Base, 'onResize'> { onResize?: (width: number) => void }`.
- 7dbb351: A promise that nobody awaits no longer ends the server, and `handleError` hears of it.
  
  Changes (Servers): when a promise fails that nobody awaits (`void audit()` in an endpoint, with the audit service away), a server on Bun, Node or Deno logs the error with the id of its request, calls `handleError` once with `where: 'background'`, and goes on. The process ended at once, every request in flight was cut, and the log had neither the request nor a word of `handleError`. Bun knows the request of such a promise since 1.5; below it, and for work that no request began, the error is in the log only.
  
  Changes (Servers): after an error that a timer or an event throws, the server finishes the requests it has, runs `onStop` and ends with exit code 1. It ended at once. With several workers the main process starts another one, as before.
  
  **What to do:** nothing, unless your process should end at a promise that nobody awaits, as before. Then listen to `unhandledRejection` yourself, and end it there.
  
  Changes (Servers): an app that listens to `unhandledRejection` or `uncaughtException` of the process itself, as some error trackers do, has these errors to itself and decides what becomes of the process, as before. With `server.shutdown.signals: false` both are left to your own program too.
  
  Changes (Servers): work that `handleError` itself gives to `ctx.defer`, such as a report to an error tracker, is only logged when it fails, on both runtimes. `handleError` was called for that too, and so again and again while the tracker was away.
  
  Changes (Servers): a call in `ctx.defer` that is made with `ctx.request.signal` and ends because the visitor has left is no error, on both runtimes, as in the handler itself. The log and `handleError` had it.
- bb97d1e: A client that stops reading an answer no longer keeps its connection.
  
  Changes (Servers): a client that takes nothing of an answer for `server.limits.requestTimeout` (60 seconds) loses its connection, on Node and on the Rust server. Over HTTP/2 and HTTP/3 only that answer ends. On Bun 1.5 and newer this holds for static files, and comes up to three times as late. Before, the connection and what waited in it stayed for as long as the client did. A slow client keeps its connection, and so does one whose stream has nothing to send. A download that somebody pauses for longer goes on where the answer has ranges, as static files do, and starts again where it has none.
  
  **What to do:** answer large downloads with [`file()`](/docs/openapi#download-ranges) and its `range` option. If your app sends files of more than 1 GB through nginx, set `proxy_max_temp_file_size 0;` there. By default nginx keeps the first gigabyte for a slow visitor and reads on when the visitor has taken it, which can last longer than the limit.
  
  Changes (Servers): on Node over HTTP/2, the other requests of a connection are answered while an answer of more than 10 MB goes out in one piece. Node refused them with `ENHANCE_YOUR_CALM`.
- a38b861: `<progress value={done.value}>` and `<meter>` no longer stop the island at a value that is no number, such as `NaN`.
  
  Changes (Pages): in an island, the `value` of `<progress>`, `<meter>`, `<li>`, `<button>`, `<option>` and `<data>` is written as an attribute, as the server does it. Before, it was set as a property, which made `0` or an empty text of `undefined` and `null`. Without a `value`, a `<progress>` shows now that something is going on, a `<li>` goes on counting, and an `<option>` stands for its text.
  
  **What to do:** pass the value that you mean: `<progress value={done.value ?? 0}>` for an empty bar, `<option value="">All</option>` for an option that stands for nothing.
- 9269f1e: Changes (Languages): the forms of `plural()` can hold other values: ``plural(n, { one: `# file in ${folder}`, other: `# files in ${folder}` })`` is one message with the slot `{folder}`. Such a call was left out of the catalogs and showed the source language on every page.
  
  Changes (Languages): a form with `{name}`, `<0>` or `\` in its text shows them as written, on both servers. They were read as a slot, a tag and an escape, and lost. In the catalogs `{`, `<` and `\` of a form are escaped now, as in every other message.
  
  **What to do:** run `fyrqo i18n extract`; the old translation of a form with one of these marks is kept as `fuzzy` until it is confirmed.
  
  Changes (Languages): the build and `fyrqo i18n` name, with file and line, what looks translated and is not: a `plural()` whose forms are not written in the call, and `message()`, `plural()` and `/* @i18n */` in a `.ts` or `.js` file that `i18n.scripts` does not cover.
  
  **What to do:** add the file to `i18n.scripts`, or mark the call with `/* @i18n-ignore */`.
- eca0fa8: Changes (Data): `ctx.kv.set("started", undefined)` fails with an error that names the key, on both runtimes: `ctx.kv.set("started"): the value is not JSON-serializable`.
  
  **What to do:** if a key-value driver of yours in Rust calls `fyrqo::data::encode(value)`, give it the key too: `fyrqo::data::encode(key, value)`.
- 1e425f2: Vercel's stored pages (`isr.pages`) know the languages of an app.
  
  Changes (Hosts): on Vercel, a page in `isr.pages` has a stored copy for each language that has its own prefix in the path, also at a translated address (`/es/noticias`). Before, only the address in the config had one, and the build refused `/es/news`. With `routing: 'prefix'`, a stored page answered `503`.
  
  Changes (Hosts): a build for Vercel stops when a page in `isr.pages` has several languages at one address (`i18n.routing` is `domain`, `query` or `none`). Vercel kept one of them for all readers.
  
  **What to do:** in such an app, use `export const revalidate` in the page in place of `isr.pages`.
- b287ee6: Changes (API): a visitor who leaves an event stream (`stream()`) is no error any more. Each one who left while the stream waited for its next event was reported: a line in the log and a call of `handleError`.
- 750216b: Changes (Build): the check for private variables in `fyrqo/vite` covers what a Web Worker imports. It is right about more names, too: a value from `define` in your Vite config is accepted, files that `include` leaves to another plugin are not checked, and tests in Vitest may read every variable. Errors and breakpoints show the line of your component in dev and in the build.
  
  **What to do:** if the build now stops at a worker, take the variable out of its code. If everyone may read it, start its name with the `envPrefix` of your Vite config, which is `VITE_` unless you set another one. When a secret was in a worker of an app you published, replace the secret.
- cefe47a: Changes (Build): `fyrqo build` warns when a route behind a `guard` gets a `cache` that a CDN may keep from outside the guard, such as `rules: { '/**': { cache: 'public, max-age=60' } }` in the config or a layout further out. The CDN would give the answer to everybody, without asking the guard. So it does for a `Cache-Control` in the `headers` of the config. The headers are as they were.
  
  **What to do:** write `export const cache = 'private, no-cache'` beside the guard, or the `cache` you want when the answer is for everybody. Where the config's `headers` say it, write a `Cache-Control` for the guarded paths there, after the one for all.
- 1faaef3: Changes (API): `fyrqo api diff`, `fyrqo api verify` and the changelog of the API reference page also compare webhooks, callbacks, the type of an answer's header, and how a parameter is written (`style`, `explode`, `content`). They said nothing about those. A field that is gone from a webhook counts as breaking, since the client receives it.
  
  Changes (API): the changelog of the API reference page also names a header that only the newer version's answer has, such as `response 200 header Cache-Control`. It named only one that was gone.
  
  Changes (API): so the count above that changelog, `… breaking, … compatible`, can be higher than before for the same two versions.
- c3e8f01: Changes (Servers): the files in `/.well-known/` (`security.txt`, `apple-app-site-association`, what a plugin writes there) are served, on Cloudflare too where only the paths of files go past the app. They got a 404 without `server.static.dotfiles`. The app's own servers still answer any other name that begins with a dot with a 404, also inside that folder.
- ef72881: Changes (API): the [typed client](https://www.fyrqo.com/docs/openapi#typed-client) asks for what the schemas of an endpoint take. A field with a default may be left out of a query or a body, a field that a library's schema transforms has its type from before that, and a query with a required field must be given. The client asked for what the handler gets: `limit` although it has a default, a `Date` where the endpoint reads a text. A call without a required query field compiled and got a 400.
  
  **What to do:** TypeScript names the calls without a required query field. They got a 400 before.
  
  Changes (API): in a handler of `route()` or `implement()`, a body field with a default is always set in the types too, as in `query` and `params`.
  
  Changes (API): an endpoint that implements a contract and can also answer `problem()` is typed for the client, which got `unknown`.
  
  Changes (API): in such an endpoint too, `tsc` stops with `error TS2345` at a handler whose json() is not the contract's body (TS2322 where the handler is a single expression). Only the development server found the wrong body.
  
  **What to do:** where TypeScript names such a handler, give the value in its `json()` the type of the contract, for example `const roles: Infer<typeof User>['roles'] = ['viewer']`. Without it, `roles` is a `string[]`, which a list of `s.enum([…])` does not take.
  
  Changes (API): the typed client types a route id (`/api/users/[id]`) from the endpoint's module alone. With the OpenAPI document on, the types of the last build came first: the same code could pass on one machine and fail on another, and an endpoint without `responses` was `unknown`. A path with `{id}` has the types of the last build, as before. `fyrqo sync` and `fyrqo build` remove `.fyrqo/types/api.d.ts` when the app has no document any more.
  
  Changes (API): the `ctx` of a handler in `route()` or `implement()` can name its route, `(ctx: RequestContext<'/teams/[id]'>, { body }) => …`, as that of a plain handler can. `ctx.locals` then has what the `before` hooks of the layouts and of the file return. It was `unknown` there.
- cd1683a: Changes (Pages): the history entry of a menu or a dialog that was closed stays if the page was given another address while it was open, if the browser follows a link to another site or fetches a file, and on a page with a frame in it (an embedded map, a video, a preview). The next one that opens takes the entry over, and Back goes past it. Before, the page always stepped back over that entry. The new address was lost, a frame went back too, to where it was when the menu opened, and in Chrome a download or a link to another site that was chosen in a menu went nowhere if the answer took longer than the step. In all other cases no entry stays, as before.
  
  An address that the page is given while a menu or a dialog is open stays however that closes, with what your app keeps in `history.state`. (In Safari before 26.2 and Firefox before 147 it stays unless Back closes the menu.) Before, a filter chosen in a menu and kept with `searchParam` was lost as soon as the menu closed. If your app writes to the address that a dialog is open, take it away in the dialog's `close` event.
  
  A page that was scrolled while a menu was open opens there again after Back and Forward.
  
  Going back two or more entries at once from a page with a menu open shows the page it leads to. Before, only the address changed.
- 8bc3ce3: Changes (Pages): with client navigation, what other scripts add to `<head>` and `<body>` stays when another page opens: a chat, a consent banner, the styles that a library writes once, and classes and attributes on `<body>`. Before, all of it was gone after the first link. What a page brought still goes with that page, also when a script moved it into `<body>`. What an island or a custom element of a layout moved there out of itself, such as the panel of a menu, stays with it.
  
  **What to do:**
  
  - When your code adds something to `<head>` or `<body>` for one page only, or a class to `<body>`, take it away as that page is left, for example with `onCleanup` in the island that added it. Otherwise there is one more of it after each visit.
  - What a script other than an island adds while the document is still loading (before `DOMContentLoaded`) counts as the page's. Put `data-fyrqo-keep` on it to keep it.
- b244b58: Changes (Rust): a `#[fyrqo::api]` endpoint checks a body the way serde reads it. A field with `skip_serializing_if` and no `default` is required, and `#[serde(deny_unknown_fields)]` refuses other names. Both let a wrong body through before, and the answer was a 500 instead of a 400.
  
  Changes (Rust): in the OpenAPI document and in the typed client, the answer of such an endpoint has every field that Rust writes: `Option<T>` is `T | null`, and a field with `default` is always there. Only a field with `skip_serializing_if` can be missing. Both were optional before.
  
  Changes (Rust): the build stops at `#[serde(alias)]` on a body and at a `Serialize` or `Deserialize` written by hand, names what it does not support, and reads `#[cfg]` and `#[cfg_attr]` on fields. A name such as `#[serde(rename = "from")]` no longer stops it.
  
  **What to do:** where the build stops at an `alias`, remove it, or write the endpoint as a `+server.ts` that calls a `#[fyrqo::export]` function. The alias never worked: a request with it was refused.
- 1a91dad: `fyrqo init` in an existing project ends with what your own `package.json`, `tsconfig.json` and `.gitignore` still need: scripts that run Fyrqo, the compiler options for strict types, TSX and imports with an extension, and `.fyrqo`. `fyrqo doctor` finds the same. Before, it had nothing to say about them.
- 46e8add: A build that fails names the file and the line of the problem, as in `src/components/Cart.tsx:2: Could not resolve: "no-such-icons"`. Before, it only said what was wrong.
- 73dd4bd: Changes (Build): a name in `publicAssets.exclude` leaves out everything in the folder of that name: `['internal']`, `['internal/']` and `['./internal/**']` are the same. Before, only `internal/**` left it out, and the shorter forms published the folder without a word. The build warns about a name in `exclude` that is not there.
  
  **What to do:** if you had one of the shorter forms, deploy again, and take the files of that folder out of your host's and your CDN's caches.
  
  Changes (Build): a name in `publicAssets.include` publishes everything in the folder of that name. Before, `['shared']` meant only a file called `shared`, so nothing of the folder was in the build. The build warns about an `include` pattern that matches no file.
  
  **What to do:** look at the names in your `include` lists. Where one is a folder in `public/`, all of its files are published now: if you publish only some, name those instead.
- 50b025d: Changes (Build): a stylesheet that only browser code imports is in the app's CSS now, after the other rules, and with `css.split` in the sheet of each page that can load it. An example is the stylesheet of a dialog that an `onClick` loads with `import()`. Before, the build wrote it to a file that no page linked, so the dialog had no styles.
  
  A stylesheet that a module imports as text, for the shadow root of an element (`import css from './card.css' with { type: 'text' }`), is that text on the server too, and its rules are no longer in the page's CSS.
  
  Changes (Build): a stylesheet of yours with a `{`, `(`, comment or text that never ends, or with a `}` too many, stops the build with its file and line. In a stylesheet of a package it is a warning, and only the rest of that file can be lost, as in a browser. Before, the rules of the files after it were lost without a word.
  
  **What to do:** repair the line that the message names.
  
  A file that ends with `@layer a, b` without a `;`, with `};` or with a `// comment` no longer costs the first rule of the file after it.
  
  `@import "/fonts/site.css"` loads the file from `public/` in the browser, as `url("/fonts/a.woff2")` does. Before, the build failed. An `@import` that browsers skip, because it is below other rules or has no quotes, is a warning.
- c6f7820: Changes (Build): `pwa.serviceWorker` and `pwa.manifestPath` can name a folder, as in `/shop/sw.js`. Every build with one ended with `ENOENT`.
  
  Changes (Build): an app with a manifest of its own in `public/` is not told any more that `pwa` has no icon.
- 0a71b74: Retries and delayed jobs run on time on Cloudflare Workers when the jobs wait in a database.
  
  Changes (Hosts): a Worker with `jobs.driver: 'database'` gets a cron trigger that fires every minute (`* * * * *`), also when no job has a schedule. An app whose own Wrangler config has such a trigger gets no second one. A retry or a delayed job waited until somebody sent the next job, or for the next schedule.
- 993e3d9: On Rust Workers, an SSE connection to a channel keeps its heartbeats after a message. Before, they stopped there. With `cloudflareAdapter({ realtime: 'isolate' })`, Cloudflare then ended the connection at the next one, and the client connected again and missed what was sent meanwhile.
- 4507069: Changes (Servers): with several workers (`server.workers`, one per core by default on a TypeScript server), `revalidatePath()` and `revalidateTag()` now drop the copies of every worker before they return. Until now only the worker that ran the call dropped its copy, and the others went on serving the old page for as long as `revalidate` said, so visitors saw the old and the new page in turn. The start no longer warns about the response cache. Other machines, and processes that something else than Fyrqo starts, are still not told: the guide says how to reach them.
  
  Changes (State): the workers of one TypeScript server share every store with `scope: 'app'`, with nothing to set up. A feature flag that was switched in one worker stayed as it was in the others until the server restarted. Now each change reaches all of them within milliseconds, also a worker that starts later; of two changes to one field, the later one stays. A function, a connection, an instance of a class or a change larger than 64 KB stays in its worker, and the server says so once.
  
  **What to do:** set `sync: false` on an `app` store that each worker has to keep for itself: its own statistics, a count, a lock, what it is working on. Otherwise the last worker that changes a field overwrites what the others hold there. For a total of all workers, count in your database.

## 0.23.1

### Patch Changes

- 126ce08: Pages with islands are ready sooner. Since 0.23.0 an island that starts tells which branch of a condition the server sent. For that it parsed the HTML of many templates it did not need, and of every icon that was there already. Now it parses what it shows, and an icon that is the same stays as it is without that. On a page of a documentation site with 40 icons, a slow processor was blocked for 140 ms with 0.23.0, and for 75 ms now.
  
  The code of an island and the start of each island are tasks of their own now. A click, typing and the next frame no longer wait for all of them together.
  
  Changes (Pages): the loader in pages with islands, the inline `<script type="module"…>` that wakes each `fyrqo-island`, gives the browser a turn before each start (`setTimeout`). It grows from 1.46 to 1.48 KB (Brotli).
  
  Changes (Pages): an app with islands or client navigation loads other `client code`, `at most 0.3 KB more` with Brotli.

## 0.23.0

### Minor Changes

- a01fc8b: Changes (Servers): `fyrqo start` with several named apps gives each app an address of its own. Before, apps without a `port` all listened on 3000 (or on `PORT`), and on Linux a visitor got any one of them.
  
  - An app with a `port` or a `server.listen` keeps it, also when `PORT` is set. The others get ports in a row: 3000, 3001, 3002 and so on. `--port`, `PORT` or `server.port` at the top of the config is the first one. The start prints each address.
  - Two apps with the same address stop the start, with both names. A `server.admin` at the top of the config is such an address, because all apps have it: give each app its own `server.admin.port`. `fyrqo build` and `fyrqo doctor` warn about it before.
  - `start()` from `fyrqo/serve` refuses a second app on an address that is in use by the first.
  - An empty `HOST` variable counts as not set, as on the Rust server.
  
  **What to do:** if a proxy or a health check uses one port for all apps, look where each app listens now, or give each app a `port`. Two apps with the same address stop the start, so give each app a `server.admin.port` of its own if `server.admin` is at the top of the config.
  
  `fyrqo start web` alone works as before: `PORT`, the app's `port`, or 3000.
- a01fc8b: Changes (Servers): an `init` in `src/hooks.ts` that fails is tried again until it works. Before, a server whose `init` threw once
  (the database was a moment late) answered 503 until somebody restarted it, and with several workers a part of the
  visitors got that 503 while the others were served.
  
  - The TypeScript and the Rust server try again after 1 second (`server.restartDelay`), then 2, 4 and so on, up to 30.
    Readiness (`/_fyrqo/ready`) says 503 `failed` meanwhile, and the log names the error once for each try. Background
    jobs start when `init` has worked.
  - On hosts that start per request (Workers, functions), the next request runs `init` or `onStart` again. A failure
    answers 503 with `Retry-After: 5` there too, and is logged.
  
  **What to do:** write `init` so that it can run twice in one process. Close what it opened before it throws. To end the
  process instead, so that a service manager starts a new one, call `process.exit(1)` in `init`.
- d207578: Changes (Hosts): on AWS Lambda, work after the answer is no longer lost: `ctx.defer`, `background()` hooks, the jobs a request
  sends and the refresh of a page with `revalidate`. The function now ends when that work is done. With the handler
  `index.handler` the visitor waits for it.
  
  **What to do:** give the function a timeout that covers this work (Lambda's default is 3 seconds).
  
  The new handler `index.stream` is for a Function URL with the invoke mode `RESPONSE_STREAM`. The answer goes out as the
  page renders, and nobody waits for the work after it.
  
  Scheduled functions on Lambda and Netlify now also finish the jobs that a job sends.
- 1ccba2b: Fyrqo needs Bun 1.4.5 or newer, and its tests run on that version too, not only on the newest one. Older ones never
  worked completely: with Bun 1.4.0 `fyrqo dev` answered with build errors after an edit.
  
  Changes (Build): with a Bun older than 1.4.5, every command starts with a line that says so.
  
  **What to do:** `bun upgrade`.
- 221bb2d: Give `reactive` state its own copy of the data you put in, and keep every row the same object.
  
  Changes (State): `reactive(data)`, assigning, `push` and `set` copy plain objects, lists, Maps and Sets. Writes no longer reach the object you passed in, later changes to it no longer reach the state, and `reactive(data)` twice gives two states. A module constant, a store's defaults and a history step never change with the state, frozen data works, and two requests on a server share nothing.
  
  **What to do:** if you relied on that, read and change the state itself, and share the state instead of the data. Write through the state, not into `toRaw(state)`: an object you put in there by hand is no longer made reactive.
  
  Changes (State): `set(state, value)` updates only what differs, without `reconcile`. From another `reactive` state it copies. A value of another kind (a list into an object) is ignored.
  
  Changes (State): when a `mutation` fails, the changes `optimistic` made to `reactive` state are undone, also new keys, list items, Maps and Sets. What was changed in the meantime stays.
  
  Changes (State): an app that uses `reactive` loads about 2.1 KB more (brotli). For others it is a few bytes.
  
  - A row you read and put back (`filter`, a spread, `toSorted`, `map`) stays the same row: `===` and `indexOf` find it, and `For` keeps its elements. After `$undo`, `$redo`, `$reset` and `$revert` the rows are the same objects too, and `$dirty`, `$changes()`, history and saving go on working for each one.
  - A changed value in a `Map` or `Set` reaches what read it through `values`, `entries`, `forEach` or a spread. Stores see, save and reset such fields, and `set` writes into them. For that, `deep` compares the objects in a `Set`, and objects that are keys of a `Map`, by what they hold, in their order.
  - `draft` works on a `reactive` object and leaves it as it was.
- 70f9a0b: Changes (Rust): `fyrqo build` for the Rust runtime stops on methods and operators that did something else there than in JavaScript, and says what to write instead. On the TypeScript runtime, `portable: true` checks the same.
  
  **What to do:** build once, and change what the build names:
  
  - `xs.reverse()` changes the array itself. Reverse a copy: `[...xs].reverse()`.
  - `.keys()`, `.values()` and `.entries()` give an iterator. Use them in `for…of`, in `[...xs.entries()]` or in `const [a, b] = …`.
  - `.get()` reads a form, `searchParams` or headers. A function that takes a form says so in its type, `(form: FormData)` or `({ form }: { form: FormData })`.
  - A form's fields are read by name, `form.get('email')`: as on the TypeScript runtime, `form.email` and `{ ...form }` have none of them, and `form.entries()` can't be used.
  - `toString`, `constructor`, `hasOwnProperty` and the like can't be read as fields, and an object literal can't set `__proto__`.
  - Write `undefined` for a hole in an array (`[1, , 2]`), `throw new Error('text')` for `throw 'text'`, and `typeof window` for `typeof process`.
  
  Changes (Rust): on the Rust runtime, `x++` counts when `x` holds text, `{ ...text }` spreads the characters, and errors have their JavaScript names: `e.name` is `RangeError` for `'a'.repeat(-1)`, and `SyntaxError` for `JSON.parse('{')`.
  
  More messages of the Rust build say what to write instead: for `for (;;)`, `while`, `continue`, `in`, `instanceof`, enums, `Array.from()`, `Object.assign()`, `Intl` and others.
- 70f9a0b: Changes (Rust): on the Rust runtime, a member of `null` or `undefined` (`user.name`, `user.tags.map(…)`, `const { name } = user`) throws a `TypeError`, as in JavaScript, and so does a method the value does not have. The request ends with a 500, or your `catch` gets the error. Such a read gave `undefined` before.
  
  **What to do:** write `user?.name` where a value may be missing. The TypeScript runtime, and so `fyrqo dev`, throws in the same places.
- d207578: Changes (Hosts): server code on Cloudflare and Vercel is bundled for the host it runs on. Before, it was bundled for a browser,
  with stand-ins for Node's modules: `createHash` from `node:crypto` built and then failed on every call.
  
  - **Cloudflare**: Node's modules (`node:crypto`, `node:net`, `node:fs`…) are the ones Workers has, in your code, in the
    packages it uses and in `src/worker.ts`. Routes and packages can also import Cloudflare's own modules, such as
    `cloudflare:sockets`.
  - **Vercel**: `assert`, `async_hooks`, `buffer`, `events` and `util` are the ones the Edge runtime has. `os`, `path`, `url`
    and the other small ones are still added to the function. An import of any other module stops the build, with the files
    that lead to it. The build warns about modules that are loaded with `import()` or a package's `require()`: they fail only
    when that code runs.
  - **Packages** with an entry for the host (`workerd`, `edge-light` or `worker` in their `exports`) give that one. A package
    whose entry for servers needs no Node module gives it instead of the one for browsers.
  
  **What to do when a build for Vercel stops now:** use the global `crypto.randomUUID()` in place of the one from `node:crypto`,
  `crypto.subtle` for hashes, and web streams for `node:stream`. A page with `prerender` can still read files: load the
  module where you use it, `await import('node:fs/promises')`.
- b114233: Changes (Build): an app that uses a package with a native part, such as `sharp`, or a package that reads files next to its own code now starts from its build output alone. A bundle cannot hold such a package, so `fyrqo build` copies it with all it needs into `node_modules` next to the server (`dist/node_modules`, `dist/node/node_modules`, …) and names it at the end. An app without such a package gets the same output as before.
  
  **What to do when the build names a package:**
  
  - Deploy the whole output folder, `node_modules` included. The Dockerfiles in the guide already do. A copy step of your own for that package is no longer needed.
  - Build on the kind of machine the server runs on: a native part is made for one system, one processor and one C library.
  - On Deno, add `--allow-ffi` for a native part.
  
  The build also lists packages whose files it cannot copy, because their code is compiled with the app (linked from another folder, or with JSX or CSS). Those files must be installed where the server runs. The guide shows the lines for a Dockerfile, also for packages that are only named in a string.
  
  `loadApp` in tests loads these packages from where they are installed. An adapter of your own gets the copies through `bundle()`. A `.node` or `.wasm` file that your own code imports now goes along with the server too, wherever an adapter puts it. In `fyrqo dev`, an installed package that calls `require` with a name it puts together is loaded once and kept across edits, as other packages are.
- d207578: Changes (Hosts): services of one project no longer replace each other on Cloudflare, Vercel and Netlify. Each one has its own
  name, `<app>-<service>`, its own output folder and its own deploy command, which the build prints. When two would still
  take the same name, route, queue or folder, the build stops and names both. An app without `services` is built as before.
  
  **What to do when you deploy services:**
  
  - **Cloudflare**: the Worker of the service `web` is now `<name>-web`, with the `name` of your Wrangler config. Deploy it
    with the printed command, `wrangler deploy -c dist/web/cloudflare/wrangler.json`. The first deploy makes a new Worker:
    set its secrets again. Durable Objects start empty, and the default jobs queue is `<name>-web-jobs` (`jobs.queue` keeps
    the old one). To go on with the Worker you have, add `--name <its name>` to the command, or give the service an
    environment or config with that name: `cloudflareAdapter({ env: 'web' })` as its own adapter.
  - **Vercel**: the output is in `dist/web/.vercel/output`. Deploy it with
    `vercel deploy --prebuilt --cwd dist/web --project <your project>`.
  - **Netlify**: the functions are in `dist/web/netlify/functions`. Deploy them with
    `netlify deploy --no-build --dir dist/web/client --functions dist/web/netlify/functions --site <your site>`.
  - **Builds on the host's machines** (a connected Git repository): build one service there, with `fyrqo build web`. The
    output is then where it was. A build of two services for the same host stops there.
  
  `fyrqo dev --all` with the Cloudflare adapter runs `src/worker.ts` once per service. The second service stopped the first
  one's before. The Netlify adapter also removes the functions of earlier builds, so a schedule you removed stops running.
- 279efcf: Stop an OpenTelemetry collector that is slow, away or overloaded from slowing down requests or a stop. `telemetry()` now sends one request at a time. After one that failed it waits as long as `Retry-After` asks, or about a second, then twice as long each time, up to 30 seconds. Before, each request could start a send while the collector was away. A batch that the collector refuses for good is dropped, and the next ones are still sent.
  
  `fyrqo_telemetry_spans_dropped_total` in the metrics counts the spans that never arrived.
  
  Changes (Servers): a stop runs `onStop` first and then sends the telemetry that is left. It waits at most `telemetry.stopTimeout` for that, 2000 ms unless you set it. A silent collector could use up the whole `shutdown.timeout` before and leave `onStop` no time.
  
  **What to do:** raise `stopTimeout` if your collector needs longer to take the last spans. A Rust program that drives `fyrqo_server::Server` itself has to call the new `stop_telemetry()` at its end: `idle()` no longer sends the last spans. `fyrqo_server::serve()` does it for you.

### Patch Changes

- d207578: Changes (Apps): Tauri on Android with the Rust runtime: a form, an action or an API call that sends data answers 501 and says
  why. Android's WebView does not pass on the body of a request, so before, the route ran without the data and could
  store an empty record. A build for Android prints it too. A form without fields looks the same and is refused as well.
  Desktop and iOS are as before.
  
  **What to do:** in an Android app, send data over a channel or to a server of your own.
- 05d8777: `fyrqo api diff` compares unions as sets of alternatives, and looks at every rule of a schema. An object that becomes a union, or a union that becomes an object, is reported as breaking when an old client can break on it. Before, that counted as a wider or narrower type and passed. What can't be shown to fit is breaking.
  
  `fyrqo api verify`, `api.implements` and the changelog in the API reference use the same comparison.
  
  Changes (API): `fyrqo api diff --fail-on breaking`, `fyrqo api verify` and the build with `api.implements` can stop on a change that passed before.
  
  **What to do:** read the lines marked `breaking`. If the change is meant, publish it as a new version of the API, or keep the old form beside the new one, for example as one more branch of the union.
  
  **What else changes for an app**
  
  - These are compared now too: `additionalProperties`, `patternProperties`, `propertyNames`, tuples, `multipleOf`, `uniqueItems`, `contains`, `not`, `if`, `dependentRequired`, `dependentSchemas`, the `unevaluated…` keywords, discriminators, and keywords beside a `$ref`. A field added to an answer that allowed no other fields is breaking.
  - No longer reported: another order of branches, and the same type in another form (`nullable` or a union with `null`, `enum` or a union of `const`s). Two paths that differ in the name of a parameter only, each with its own methods, are two sets of operations.
  - Large documents whose schemas name each other are compared in seconds. A schema with a name is reported once for each body, at the nearest place that uses it, and a body lists up to 100 breaking changes and 100 others.
- 97e68aa: Client navigation: Back to a place in a page (`/docs#install`) loads that page once when there is a new deploy, when the server fails or when the connection is gone. Before, the page being left stayed on screen under the other address, and the router asked the server for the new one again and again.
  
  `refresh()` at an address with a `#fragment` loads the new version of the page too, in both navigation modes. So does a language switch that keeps the address.
- 428041d: The browser file of a page or a layout holds the file's islands and what they need, and nothing else of the file. Every option stays on the server, `before`, `after` and `rules` included, and so do the page's markup, its other exports, its comments, and each branch at the top of the file that only a server takes (`if (typeof window === 'undefined') { … }`). A page with an island may use hooks that import `fyrqo/server`.
  
  Changes (Pages): a statement at the top of a page file runs in the browser only when it may change something an island of that file uses, or when it is written for the browser: it uses `window` or a hook of `fyrqo/navigation`. The build follows your app's functions for this. A package's functions are not read.
  
  **What to do:**
  
  - Move other browser code to an island's `onMount`, or to a module the island imports.
  - Make a call of a package's function that does change its argument a statement of its own. `register(labels)` counts as a change of `labels`, and `const kinds = picklist(KINDS)` as none.
  
  Changes (Pages): an island that uses an option of its page, such as `search` or `rules`, stops the build with the file and line. An option that changes something an island uses stops the build too.
  
  **What to do:** put the value both need in a constant of its own, or pass it as a prop. Make the change in a statement of its own.
- f3f896d: Three messages name what helps: `ctx.session` without the `sessions()` plugin asks for that plugin, `fyrqo info` shows the adapter an app without an `adapter` gets, and the Rust build says that a file with `message()` belongs in `i18n.scripts`.
- f3f896d: Changes (API): the typed client takes the `params` of a path also when the `route()` of its endpoint has no schema for them. Until now TypeScript refused them there, and the call failed with `Missing param "id" for /api/users/[id]`. The `params` of a path like `/api/greet/[[lang]]`, where all of them are optional, can be left out.
  
  **What to do:** where TypeScript now asks for `params`, give the call the ones of its path.
- 535aa55: `close()` on a channel connection lets what was sent arrive. Over WebTransport the last messages could be lost, and Chrome could crash the tab. Now the client ends its stream, and the session once the server has taken the last message. A server that takes nothing for 5 seconds is left. Over SSE, POSTs on their way were cancelled: now they reach the server first. `close()` still returns at once, so an app that waited before it can drop the wait.
  
  Closing a connection that is not open yet ends the attempt on every transport, `onState` hears `closed` once, and no event is delivered after `close()`.
  
  A burst larger than WebTransport's queue limit loses nothing: what the stream took arrives and is answered, and the rest leaves over the next connection. For that, `acceptWebTransport` writes the last answers before it ends the stream of a client that sends no more.
- f3f896d: Changes (Hosts): `fyrqo sync` declares Cloudflare's own modules for TypeScript (`cloudflare:workers`, `cloudflare:sockets` and the others), and `env` of `cloudflare:workers` has your bindings. So `src/worker.ts` extends `DurableObject` and the other classes without a declaration of yours. An app that has these declarations already keeps them: those of the `types` in its `tsconfig.json`, of the file that `wrangler types` writes, or its own.
  
  **What to do:** nothing, unless a `// @ts-expect-error` stands above such an import. Remove that line.
- 591053f: `compression()` on the Rust server compresses a file once and keeps one copy of it, whatever query or spelling its URL has. This happens beside the requests: other visitors no longer wait while a large file is compressed. Whoever asks for a file first waits one second at most for its copy, and then gets the file at the `dynamic` quality. Files without a hash in their name are kept too, so they are no longer compressed for every visitor.
  
  On both runtimes the copies of files in memory now have a limit: about 64 MB together, or 64 KB for each of your `cacheEntries` when you set more than 1,000. The Rust server keeps copies of pages apart from them, with a limit of the same size. `cacheEntries: 0` keeps no copy and gives every answer the `dynamic` quality.
- 535aa55: Changes (API): `connect()` does nothing while a server renders a page: no request, no socket, no error. An island that connects as it renders, or at the top of its file, used to fail its page or to leave connections open on the server. Now the page shows the state `connecting`, and the browser connects.
  
  **What to do:** if a component waited for a channel's answer while it rendered on the server, load that data in the page's `loader`: there is no answer any more.
  
  Outside a browser `connect()` without `baseUrl` no longer throws. Nothing connects, and its calls reject with a `ChannelError`. With `baseUrl` it connects from scripts, endpoints and other servers as before.
  
  The realtime guide now shows `connect()` in `onMount`, with its clean-up.
- 535aa55: A Rust channel handler that panics answers its own message with a 500, as a handler that throws does on the TypeScript runtime. The connection stays open and `presence()` stays right on every transport. Before, the visitor's WebSocket broke and left them in their rooms, and a WebTransport listener stopped for everybody. A `join` that panics refuses its connection, a `leave` that panics still ends it, and `Listener::run` returns only at shutdown.
- b114233: Find every font and image a stylesheet names. Quotes, commas and parentheses in class names, as Tailwind writes them (`content-['']`, `bg-[url('./photo.png')]`), no longer hide the files after them, and escaped paths such as `url(./my\ photo.png)` are read as a browser reads them. The build now warns about a `url()` that browsers skip because its path needs quotes, and names the stylesheet of an unknown file type.
  
  Read `@import"./a.css"`, comments inside an `@import`, and an `@import` without a semicolon at the end of a file. Keep the space in selectors such as `.a\: .b` when minifying. Compare Tailwind's arbitrary values correctly in the warnings of `css.split`.
- f3f896d: Changes (Data): `ctx.db` has the type of the driver your config names. With `sqlite` it has `batch()` and `transaction()`, with `d1` it has `batch()`, so the `!` after them can go. The databases of `data.dbs` have the types of theirs. `AppDatabase` (`fyrqo/server`) is the type for a function of yours that takes `ctx.db`, and `platformContext()` gives the code of `src/worker.ts` the same types.
  
  **What to do:** nothing, unless a test gives `createContext()` a stand-in for the database, or a function of yours makes an `AppDatabase` and returns it. TypeScript now wants the methods your driver has there: add them. A function that does without them can say `Database` instead.
- aadf510: Changes (Languages): a prerendered page is written under the decoded name of its address, so file servers find it:
  `/ar/%D8%AD%D9%88%D9%84` is `ar/حول.html`, `/tags/a%20b` is `tags/a b.html`. Before, the file had the
  escapes in its name: static hosts answered 404 for it, and Fyrqo's own servers rendered the page again
  for each request. This concerns translated addresses in most languages, accents, and params with a
  space. Files of prerendered endpoints and link preview images (`og`) are named the same way.
  
  **What to do:** nothing, unless a script of yours reads such files by name. A character that Windows or a
  host refuses in a file name (`" # * : < > ? \ |`) keeps its escape: the static build lists these
  addresses, because most static hosts can't find them.
  
  On Cloudflare Pages, a file in `public/` with an accent or a space in its name is served as a file
  again, and a page address longer than 100 characters no longer stops the deploy.
- a01fc8b: Changes (Requests): a promise that a loader hands to its page can fail at any time without ending the server process. Before, a
  `defer`red promise that failed while the loader still ran, or that the page never showed (`throw notFound()`, a layout
  that redirected, a value without an `<Await>`), was an unhandled rejection. Bun, Node and Deno then ended the process,
  and every other visitor's answer with it.
  
  - `<Await error>`, the nearest `<ErrorBoundary>` or the region's fallback shows the failure, whenever it came.
  - `handleError` hears a failure that the page did not show, once, with `where: 'stream'`.
  - The same holds for a promise in a loader's or an action's data without `defer`, from the moment the loader returned,
    for a promise that JSX makes anew each time a region renders, and for async components beside one that throws.
  
  **What to do:** nothing, but use `defer` for work you start before an `await` in the loader. A failure of deferred data
  that you ignored on purpose now reaches `handleError`. Catch it inside: `defer(getStats().catch(() => null))`.
- a01fc8b: Changes (Hosts): the server of the Deno adapter starts on machines with more than one core, and uses them all.
  
  **What to do:** start it with `deno run -A --unstable-net dist/deno/server.js`, as the build now prints. Deno lets threads share a port only with that flag.
  
  - Without the flag one thread serves, and the start says how to use the others. Before, Deno ended the server with exit code 70.
  - The worker threads work now. Before, each of them failed and was started again every second. If you set `FYRQO_WORKERS=1` or `--workers 1` because of this, you can remove it. Each thread keeps its own memory, as each process does on Bun and Node: the start names what this concerns in your app.
- de6cdc8: `fyrqo dev` on Bun 1.4 leaves out the modules of a package that your app does not use, when the package's `sideEffects` allows it, as `fyrqo build` does. Until now it ran them.
- 05d8777: Changes (API): `file()` derives `Last-Modified` and the ETag from size and date only when the date is known.
  
  **What to do** on Bun:
  
  - A generated blob such as `file(new Blob([csv]))` now sends no validator, so a new report is never answered with `304`. Pass `etag` or `lastModified` to keep conditional requests. An upload and a date in the future are treated the same way.
  - A `Bun.file` object that is kept between requests is sent whole and without validators once the file has changed on disk. (Bun 1.4 sends no more of it than there was at first.) Call `Bun.file(path)` in the handler to keep ranges and `304`.
  - `file(Bun.file(path))` of a missing file is an error (`500`). It was an empty `200`.
- 8651940: A click made before an island is ready now reaches only the element that was pressed. Mounting can change an island, for example when a store brings back a saved cart. Until now the click then went to whatever stood in the same position, which could be the "Remove" button of another item. It now goes to the element with the same `id`, `name` and label, in the same row of a list. When that element is gone, nothing is pressed.
  
  Custom elements with fields of their own, such as the input, checkbox or button of a design system, can be used before their island is ready. What is typed stays there and is sent with the form, the first press on a checkbox or a submit button counts, and the island's handlers hear all of it once.
  
  Changes (Pages): the loader in pages with islands, the inline `<script type="module"…>` that wakes each `fyrqo-island`, grows from 1.03 to 1.46 KB (Brotli).
  
  **What to do:** nothing. If you wrote the hash of this script into a Content-Security-Policy yourself, write the new one.
- ab1585a: Computeds and `app` stores work on the server as they do in the browser, and an effect no longer wakes itself.
  
  Changes (State): an effect that writes what it reads runs once for each change, as in 0.21. Its own write does not run it again, and neither does a computed's. Everything else that reads the signal runs. In 0.22.0 such an effect ran until the value settled, or stopped after 100 runs with an error that could take its island with it.
  
  **What to do:** if an effect relied on its own write to run again, for example to work through a list one item at a time, use a loop in the effect.
  
  Changes (State): an `app` store belongs to no request, also when a page is the first to use it. Its computeds, effects, `persist`, `sync` and `$subscribe` go on for every request after that. `useStore` of a `request` or `session` store in its `setup` or its effects gives a fresh instance, not the one of the first visitor.
  
  **What to do:** if the `setup` or an effect of an `app` store used a `request` or `session` store, write what it needs into the `app` store from a hook or a loader.
  
  Changes (State): a computed in a page runs once however often the page reads it, and shows what the page wrote. In 0.22.0 a computed of a module or an `app` store ran at every read, and one made in the page kept its first value.
  
  Changes (State): a computed of a module or an `app` store that reads something of the request (a `request` or `session` store, a preference, the language) has its own value for each request, also in endpoints, loaders and hooks.
  
  - **Effects that keep waking each other** still stop after 100 runs. The error now shows the start of their code.
  - **An effect that a request makes** in a hook, a loader or an endpoint runs in that request, whoever writes what it reads.
  - **`linked`** gives `compute` the value that was written last as the previous one, also when nothing read it since.
- d207578: An island that imports a custom element (`import './price-tag'`) builds with every adapter and on both runtimes. Before,
  builds for Cloudflare and Vercel stopped with `HTMLElement is not defined`, also for packages that load fine on Node, and
  elements of your own stopped every build. The server sends the tag and leaves out a class that needs a browser. The
  element's style sheets stay.
  
  The build warns when a page that has no island imports an element: the browser never gets its code. When other server code
  needs a browser to load, the error now names the file and the imports that lead to it.
- 05d8777: Changes (Requests): a visitor can clear an optional field of a form again. An empty control becomes `null` when the field's schema allows `null`, on both runtimes. Before, it was left out, so an update kept the old value.
  
  **What to do:** to keep the stored value when a field is empty, take `.nullable()` off the field or check for `null`. Optional fields without `null` are left out as before, and an empty file picker still means no new file.
  
  - A field whose schema is a `$ref` to plain text keeps an empty text as its value, as a field with that schema written out does. Before, it was left out.
  - A list reads repeated controls and query values however its schema is written: also one that may be `null`, `anyOf` (as Zod does) or `oneOf` of lists, or behind a `$ref`.
  - Empty controls between those of an optional list are skipped, and an empty control after a filled one of the same name is ignored. The Rust runtime did this already.
  - The Rust runtime refuses an unknown field of a strict object also when it is empty, as the TypeScript runtime does.
- a4b3d18: Changes (API): on the TypeScript runtime, an endpoint answers `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `OPTIONS`, and `HEAD` through `GET`, when it exports a handler for them. Every other method gets the 405, on every host, as on the Rust runtime.
  
  **What to do:** answer another method, such as `PROPFIND`, in `handle` of `src/hooks.ts`.
- 428041d: Changes (Build): `fyrqo build`, `preview`, `start`, `deploy`, `config`, `resources`, `routes` and `jobs` work as `production` when the environment does not set `NODE_ENV`, and read `.env.production` instead of `.env.development`. `fyrqo dev` and the other commands work as `development`. The command sets `NODE_ENV` to match, so `fyrqo.config.ts` sees it. When nothing set it, it was `undefined` there.
  
  **What to do:**
  
  - **Check your build's values.** A build that ran without `NODE_ENV` took the values of `.env.development`, public variables included. It takes those of `.env.production` now. Values needed in both modes belong in `.env`. To build with the development files, run `NODE_ENV=development fyrqo build`.
  - **Run `fyrqo jobs send` and `fyrqo jobs retry` with `NODE_ENV=development`** when you mean the development queue. They work on the queue of the production `DATABASE_URL` too.
  - **Set `NODE_ENV` in the environment.** A `NODE_ENV` line in a `.env` file no longer changes what a command does.
  - **Start the built server with `NODE_ENV=production bun dist/index.js`.** It still gets its files from Bun. It warns when `NODE_ENV` is not set and there is a `.env.development`.
  
  Changes (Build): with `bun --env-file=.env.staging ./node_modules/.bin/fyrqo build`, the variables of that file win, and the app's own files add the others. Before, only that file was read.
  
  Changes (Build): the processes a command starts get the same values: the commands of `types.generate`, the translation command of `i18n`, and each app of `fyrqo sync --workspace`, which no longer sees the variables of the workspace's own `.env` files.
  
  `fyrqo build` and `fyrqo jobs` print the mode, the files they read and the variables that the environment itself sets over them.
- ae9f5c1: Changes (Requests): `fetch` in server code passes every option on to the platform's `fetch`, on the TypeScript runtime. Until now it used only `method`, `headers`, `body` and `signal` and dropped the others without a word.
  
  - `redirect: 'manual'` gives you the redirect itself, and `redirect: 'error'` fails on one. Both were followed.
  - The host's own options work: `proxy`, `tls` and `unix` on Bun, `dispatcher` on Node, `cf` on Cloudflare.
  - `integrity` is checked, on Bun too, on the answer the call ends with. Cloudflare still refuses this option. `cache`, `credentials`, `keepalive`, `mode` and `referrer` do what they do on the host.
  - A `FormData` body arrives with the right `boundary`: the other side could not read the form. An async iterable works as a body on Node. A stream no longer gets the type `text/plain`.
  - On Node, the reason of a failed call is in `error.cause` itself (`error.cause.code` is `ECONNREFUSED`), as on Bun. It was one level deeper, in `error.cause.cause`.
  
  **What to do:** search your server code for `fetch` calls with options that did nothing so far. A call with `redirect: 'manual'` now gets the 302 and not the page behind it, a call with `proxy` now goes through the proxy, and a wrong `integrity` hash now fails. If your code reads the reason of a failed call on Node, read `error.cause.code`, not `error.cause.cause.code`.
  
  On both runtimes a redirect whose `Location` holds UTF-8 characters that are not percent-encoded goes to the right address.
- ae9f5c1: A browser keeps to the `Content-Type` that you give a file in `file()` from `fyrqo/openapi`, on both runtimes, and does not guess another one from its bytes. A value your response sets stays.
  
  Changes (API): what the file() helper of fyrqo/openapi sends carries `X-Content-Type-Options: nosniff`.
  
  **What to do:** give each file its real type. A script or stylesheet sent as `text/plain` does not load any more.
  
  The storage guide's upload sample checks who writes, takes a list of picture types and sends them with `nosniff`. A new section, "Files from visitors", says how to serve any other type. If you copied the older sample, take over these checks.
- 221bb2d: Draw `For` again when the `reactive` list it shows is changed in place: `push`, `splice`, `sort`, `list[0] = item`, `list.length = 0` and every other way, with and without `key`. Rows that stay keep their elements.
- 97e68aa: Client navigation gives a posted form the time it needs, and says when there was no answer.
  
  Changes (Requests): with client navigation, a posted form has no time limit any more, as in a browser without the router. Before, an upload or an action that took longer than 30 seconds was cut off, while the server went on with it. A `navigation.fetchTimeout` in your config counts for forms too, from when the form is sent. For a form with files it starts with the answer.
  
  Changes (Requests): with client navigation, a form that got no answer has the attribute `data-nav-error` until it is sent again. It stays on the page with everything that was typed, also when a proxy answers for your server (`502`, `503`, `504`), or when the answer is no page and has `Retry-After`. Before, an empty form or the bare text of the answer took its place.
  
  **What to do:** show a message next to the button while the form has `data-nav-error`. The navigation guide has an example.
  
  A form that is sent again unchanged is the same request with the same `Idempotency-Key`. A page that exports `idempotent` places one order then, and shows the answer to the first request. Before, each click had a key of its own.
  
  Changes (API): the `409` for an `Idempotency-Key` whose first request still runs has `Retry-After: 1`, on both servers.
  
  Changes (API): an upload (`multipart/form-data`) that a client sends again with the same `Idempotency-Key` is the same request, on both servers. Before, it got a `422`, because a client makes a new boundary each time it sends a form.
- 591053f: Changes (Servers): behind a trusted proxy, `ctx.platform.clientAddress` is the IP address your proxy wrote, or `undefined`. Both runtimes now count proxies by their place in `X-Forwarded-For` and `Forwarded`, so an element without an address (`unknown`, a name, nothing) keeps its place and gives no address. IP rate limits count requests without an address together and warn. A request without the header keeps the address of its connection.
  
  **What to do:** if you see that warning, let the proxy send the visitor's address.
  
  The Rust server reads these headers byte for byte, as the TypeScript server does.
- a467cb4: A Rust Worker on Cloudflare takes letters outside ASCII in headers and cookies. A request with the cookie `city=Zürich`, or an answer with the file name `café.pdf` in `Content-Disposition`, was a 500. Now both work as on the TypeScript runtime, which reads and writes header text as UTF-8 on Cloudflare.
  
  On the Rust runtime on every host, such a header was also empty in a page from the cache and in the answer to a repeated `Idempotency-Key`. Now it is the same as in the first answer.
  
  Changes (Rust): a Rust Worker answers requests with letters outside ASCII in a header or a cookie, which were a 500 before.
  
  **What to do:** if you wrote the Worker's `fetch` function yourself, take `fyrqo_worker::Incoming` in place of `worker::HttpRequest`. The old type still works, but fails for such a request.
- d8e8229: On the Rust server a header that cannot be sent is an error, as it is on the TypeScript server. Until now the answer went out without it and the log said nothing: a download named `日本.html` lost its `Content-Disposition`. This is so for `ctx.setHeader()`, for `headers.set()` in a hook, for the `headers` of `json()` and `new Response()`, and for the path of a cookie. The log names the header and the character. `ctx.set_header()` in a Rust function logs it too, and the new `ctx.try_set_header()` returns the error.
  
  These now work the same on both servers:
  
  - The Rust server sends `headers` that are pairs (`[['x-a', '1']]`), and letters like `ü` in the `headers` of `fyrqo.config.ts`, also in a policy with `cspNonce`.
  - The TypeScript server keeps headers with such letters when a `before` or `after` hook of a Rust crate runs.
  - `redirect('/日本')` escapes the address on the TypeScript server too, where it was a 500.
  - An answer with a status that has no body (204, 205, 304) goes out without one on the Rust server too, and `domain: ''` of a cookie is no domain there.
  
  Changes (Requests): on the TypeScript server `ctx.setHeader('set-cookie', …)` adds a cookie, as on the Rust server. Until now it took away every cookie set before it. So all cookies that a `before` hook of a Rust crate sets go out, where only the last one did.
  
  Changes (Rust): on the Rust server `ctx.setHeader('x-title', '日本')` throws a `TypeError`, and `new Response(text, { status: 0 })` throws a `RangeError`, where it answered 200. Without a `catch` the request ends with a 500.
  
  **What to do:** escape text that a visitor chose, such as a file name: `` `attachment; filename*=UTF-8''${encodeURIComponent(name)}` ``.
  
  Changes (Build): a build stops at a header in the `headers`, `rules` or `security` of `fyrqo.config.ts` that cannot be sent, such as a policy with a line break in it. The TypeScript server answered every request with a 500 then, and the Rust server left the header out without a word.
  
  **What to do:** write the value on one line.
- 6c5980f: `fyrqo help` lists three options that worked and that it did not name: `--jobs` of a built server, `--limit` of `fyrqo jobs failed`, and `-d` of `fyrqo add`.
- 8651940: Changes (Pages): custom elements registered in `elements` now also load when they have no box, such as a dialog, menu, popover or tooltip that the stylesheet hides until it is open. With the default `when: 'visible'` they never loaded, so their buttons did nothing. They load when the browser is idle, or at once when the element is shown or a button with `commandfor` or `popovertarget` opens it. The press is not lost: the element opens as soon as it is defined.
  
  An element that stays hidden, for example one that your CSS shows only on phones, loads its definition when idle too. Render it only where it is used if that matters to you.
- cd38ab9: Changes (Requests): guards and `before` hooks run from the outside in: the hooks of `src/hooks.ts`, then each layout's `guard` and its own hooks, then those of the page or endpoint. So a guard sees what the hooks around it put on `ctx.locals`, such as the signed-in user. Before, every guard ran first and found nothing there.
  
  **What to do:** check the hooks outside a guard. They now run for visitors it refuses as well.
  
  Changes (Rust): at an address with a page and an endpoint, the Rust runtime sends `Vary: Accept` with a guard's own answer (a redirect, say) and with the 405, as the TypeScript runtime does. So a cache in front of the app keeps the two apart.
  
  In `sequence()`, too, a hook sees the `locals` of those before it, and what it changes on `ctx.locals` itself stays. `fyrqo dev` warns when a guard or hook reads a field that a later hook adds.
- 591053f: Changes (Rust): HTTP/3 on the Rust server now keeps `server.limits.headersTimeout`. A request whose headers are not complete by then ends, and so does a connection whose handshake takes longer. Request headers over HTTP/3 may have 64 KB; larger ones get a `431`. One connection can send 8 MB ahead of what the server has read.
- 97e68aa: Client navigation, `refresh()`, a form that is answered on its page and a language switch keep an island with children when its props are the same. Its state stays, and its children are changed in place, so what was typed in a form among them stays too. Before, other children started the island again: an app shell that is an island around the page closed its menu on every page.
  
  Changes (Pages): with client navigation, an island with children goes on from page to page, where it started again before when they were others. In the server's HTML its element has a tag of them, `data-k`.
  
  **What to do:**
  
  - An island that looked for elements among its children when it started has to look again when it needs them.
  - An island that has to start again for another record gets that as a prop: `<Gallery product={product.id}>`. With the same props it keeps its count, its chosen tab or its selected rows.
  - A `+layout.tsx` that is an island itself still starts again on every page, because the address is one of its props. To keep its state, move it into a component that the layout renders around the page.
  
  Children that arrive late (`<Suspense>` with `defer()`) are always those of the page that is open. Before, an island could show those of the page before. An island that hides its children takes all of them away, also the ones that arrived after it started, and shows them again.
  
  An island that waits for its start, for example with `client:interaction`, is in the new language as soon as the visitor switches. Before, it kept the text of the language before until it started.
- f815b9e: An island that starts keeps what the server and the visitor put on the page.
  
  Changes (Pages): text typed into a form field of an island before its code arrived stays, and so does what the browser fills in again after Back or a reload. Once the island is live, such a field sends one `input` and one `change` event, so your handlers put the text into the state. Before, an `<input>` and a `<select>` jumped back, and a `<textarea>` showed the new text while Save sent the old one. A field nobody changed shows the state, so a saved draft is back in its `<textarea>`.
  
  **What to do:** put `<form autocomplete="off">` around a `<select>` whose `change` opens a page or switches the language. Otherwise the browser fills in the old choice after Back, and the change runs again. The language picker in the i18n guide shows it.
  
  Changes (Pages): the children of an island stand between two new comments in the server's HTML (`<!--…-->`, with a brace in each).
  
  **What to do:** update snapshots of server HTML.
  
  Changes (Pages): the data of an island with children has another mark for them (`"children":"W/…"`).
  
  The children can be anywhere in the island now, also in a fragment or between other elements. An island that draws the part around them again takes them along, and one that hides them at its start can show them again later. Before, they could vanish. If their place can't be found, the server HTML stays and the island reports `fyrqo:island-error`. `{false}` or `{null}` as the only child counts as none, so `props.children ? … : …` works in an island.
  
  Changes (Pages): a component among the children of an island that needs the browser becomes an island of its own on the TypeScript runtime too, as on Rust.
  
  Changes (Pages): if the server HTML has other elements than the island wants, only that part is drawn again. The rest stays, with its focus and what was typed in it. Before, the whole island was drawn from scratch. `fyrqo:mismatch` tells of both.
  
  Changes (Pages): every module with an island loads more `client code`: about 0.1 KB, 0.3 KB with children or a form field, 0.5 KB if it has branches with the same tag or uses components of other files. An app with all of it loads `at most 1.2 KB more` with Brotli.
  
  Changes (Pages): `fyrqo build` can stop with `Size budget exceeded` in an app with islands that was close to its limit, because they load a little more code.
  
  **What to do:** raise `budgets.clientJs` by what the build names.
  
  - **Another branch.** The browser can want another branch of a condition than the server sent, for example because of a saved setting. The island now shows its own texts and attributes then. Before, those of the server's branch could stay. What a script or an extension changed in the fixed parts of an island stays, as long as the server sent the branch that the island wants.
  - **Translated pages.** When Chrome or Firefox translates the page, each value shows once, and updates throw no error. Before, the old value stayed next to the new one.
  - **`fyrqo/vite`.** `hydrate` takes over whatever `renderToString` renders. Before, text next to a value was lost: "Count 0" became "0". In development the console names an element whose HTML does not match its component.
  - An `innerHTML`, a `<style>` and a `<script>` with a value show the state after a start as well. A static `<style>` that the browser draws keeps its `>` and `&`. The content of a `<noscript>` in an island is no longer part of the browser code.
- 4494a6d: On the Rust runtime, running jobs go on while the server looks for the next ones. Before, a job that waited for the SQLite database which also keeps the queue could stop every statement on it for good. A statement that waits for its turn no longer holds up others when its own request is not read, and at a shutdown the jobs that are cut off let go of the database before they return to the queue. A job that is sent while the server starts is one of these too: a stop waits for it, and puts it back into the queue when it takes too long.
- a467cb4: A job that runs behind a request no longer sees the visitor of that request. On hosts without a job runner (Workers without `cloudflare-queues`, Vercel, Netlify, AWS Lambda), queued jobs run after some request, and on the TypeScript runtime `ctx.platform` in the job was that request's: its `clientAddress`, `cf` and client certificate, often of another person than the one who sent the job. Now it holds the host's part only, as on the Rust runtime.
  
  Changes (Data): `ctx.platform` in a job has `env` and `waitUntil`, and no `clientAddress`, `cf` or client certificate.
  
  **What to do:** put what a job needs to know about a visitor in its payload.
- 97e68aa: With client navigation, a custom element in a layout (the app shell, the side bar or the header of a component library) stays when another page opens, and on `refresh()`. The menus, listeners, scroll positions and drafts in it stay too. Only what the server changed is written into it: the page, the link that is current, a text, an attribute that the element observes. Before, any change of its markup started it again, with everything in it: with an app shell around the page, that was the whole page on every click.
  
  Changes (Pages): with client navigation, a custom element in a layout goes on from page to page, where its `connectedCallback` ran again before when its markup changed. One in the page itself still starts again when its markup changes, and so does one in a layout whose changed attribute is not in its `observedAttributes`.
  
  **What to do:**
  
  - An element in a layout that reads the address when it is connected, for example to mark the current link, has to follow the address as well: listen to `fyrqo:navigate-end` on `document`. Prismora's `<pm-nav auto-current>` follows it by itself from 0.17.0 on. With an older version, call its `syncCurrent()` then.
  - An element in a layout that has to start again for another record gets an `id` that names the record.
  - An element in a layout that prepares its children only when it is connected has to look again when they change (`slotchange`). Or give it an `id` that changes with them, so that it starts again.
  - What such an element shows over the page from its shadow root, a modal dialog or a popover, closes when another page opens, as before. An overlay of another kind is the element's to close: listen to `fyrqo:navigate-end`.
  
  A `<template>` whose content changed is now the new one after a page change, and a custom element whose code arrives between two pages shows the page that is open.
  
  Changes (Pages): an app with client navigation loads other `client code` than before, `at most 1.4 KB more` with Brotli. About 1 KB of it is in the router: what keeps islands, elements and forms over a change of page.
- 05d8777: A schema of a library checks itself on the TypeScript runtime, so no keyword of its JSON Schema stops the app or the build any more. A Zod record, tuple, `.multipleOf()` or `.meta()` works in `params`, `query`, `body`, `search` and forms, and so do their counterparts in Valibot and ArkType. Text from a query or a form still becomes the type the schema asks for, now also inside a tuple, a nullable list and a record by name pattern.
  
  Changes (API): for queries and forms, the messages of your schema library (Zod, Valibot, ArkType) arrive, for every field at once. Before, Fyrqo's messages by the JSON Schema came first (`Expected integer`, `Does not match …`) and could hide the library's. Defaults are filled in by the library alone.
  
  **What to do:** if a test or a client compares such a message, give it the library's text.
  
  **What else changes for an app**
  
  - A text that is none of the types asked for stays refused: `?active=0` is no boolean, also with `z.coerce.boolean()`.
  - A pattern with flags, such as `/^[a-z]+$/i`, is matched by the library alone, so `ABC` is no longer refused.
  - With `portable: true`, or for the Rust runtime, the build still refuses such a rule. The message now lists every place with its route, field and keyword, also in channels and job payloads. Remove the rule, or set `portable: false` for an app that runs on TypeScript only.
  - The Rust validator refuses `propertyNames`, `minContains`, `maxContains`, `additionalItems`, `dependencies`, `$dynamicRef` and `$recursiveRef` by name. Before, it read over them.
  - A JSON Schema of your own with such a rule is refused as before, now with the place of the rule in the message. A rule that takes nothing away, such as `uniqueItems: false` or `propertyNames: { type: 'string' }`, is accepted on both runtimes.
- a467cb4: Rate limits and requests with an `Idempotency-Key` work with what Workers KV can do. KV takes one write per second to a key and refuses the others. With `data.kv` on `cloudflare-kv`, that made four of five quick requests to a limited route a 500, and a quick `POST` with a key a 500 although it had run.
  
  - A count that `ctx.kv` cannot store never fails a request, with any store. The server then goes by what it counted itself.
  - Requests to a limited route no longer wait for each other on Workers KV, or on your own TypeScript store without an `increment`.
  - The answer of a handler reaches its client also when `ctx.kv` cannot keep it for a repeat.
  - A handler that the host ended on its way no longer blocks its key until the server restarts. A repeat gets a 409 for five minutes, and then it runs again.
  - `fyrqo build` and `fyrqo dev` say when an app on Workers KV uses `rateLimit`, `idempotent` or `verifyWebhook()` with `ctx.kv`: KV cannot count exactly. The [Cloudflare guide](https://www.fyrqo.com/docs/cloudflare#exact-counts) shows a store that can, and Cloudflare's rate limiting binding.
  
  Changes (Data): while `ctx.kv` fails, a route with a rate limit answers, and each server counts for itself. The log says so once. Before, every request to such a route was a 500. If a limit has to hold whatever happens, watch for that line.
  
  Changes (Data): a running request with an `Idempotency-Key` is noted under `fyrqo:idem-run:` in `ctx.kv`; the answers stay under `fyrqo:idem:`. While servers of the last version and of this one share a store, one of the last version does not see that a new one is still running a request.
- aadf510: Changes (Languages): a form post is no longer redirected to another language. The `action` of a page at `/`, and
  at every path of `i18n.neutralPaths`, runs for every visitor, and the page answers in the language of
  its address. `ctx.locale` there is the source language, also in an endpoint's `POST` at such a path.
  To answer in the visitor's language, post to the localized address: on a Spanish page `<form
  action="/">` is already written as `/es`.
- aadf510: Changes (Languages): the rules and route lists of a page count for its prerendered files in every language. A path in
  `headers`, `rules` or the route lists names a page by its route: `/docs` covers `/es/docs` and
  `/es/documentacion` too. Before, this held for rendered pages only. The file of a translated page was sent
  without the page's headers and `cache`, and a page that `FYRQO_ROUTES_EXCLUDE` leaves out was still served
  in the other languages. This is so on the Bun, Node, Deno and Rust servers, in `fyrqo preview`, and in
  what the build writes for static hosts, Cloudflare, Netlify and Vercel.
  
  **What to do:** nothing. A rule you wrote for such an address yourself (`'/es/docs'`) can go. The build warns
  when `_headers` gets more than the 100 rules Cloudflare reads.
  
  On Cloudflare:
  
  - `runWorkerFirst: 'routes'` runs the Worker first for a page in every language. It also works for an app
    with a route like `/[slug]` at the top, and for one with more than 100 patterns: files that no route
    answers stay with Cloudflare. Before, Cloudflare refused the first at the deploy, and the second lost
    its scripts and styles.
  - Pages with `routing: 'query'` or `'none'`: a prerendered page opens in the reader's language. Before, it
    led to a 404. A folder of files at a translated address no longer hides the routes there.
- 279efcf: Keep the server running when its log can't be written: the disk is full, or the program that reads the log has ended. A Node server ended then, and Deno and Rust servers failed requests. Now the line is lost, the request is answered, and the new metric `fyrqo_log_lines_lost_total` counts it.
  
  Changes (Servers): access logs, slow request lines, audit events and job lines of the production servers go straight to standard output and standard error, no longer through `console`. The text is the same.
  
  **What to do:** if your code replaces `console.log` to catch these lines, read the process's output instead.
  
  Keep the work of an `audit` hook alive after the answer (`waitUntil` on serverless hosts), and wait for it at a graceful stop, as for `handleError`. The same now holds for the `handleError` of a job. When an `audit` or `securityReport` hook fails, or the URL in `security.report` answers with an error, the event or the report itself goes to standard error after the error, so look for `{"audit":…}` and `{"securityReport":…}` there. A BigInt in the details of an audit event, or as the user's id, is written as its digits. It made the request fail before.
  
  On Cloudflare with the Rust runtime, Fyrqo's own lines (audit events, jobs, errors) now reach the Workers log. They were written nowhere.
- 97e68aa: After a visitor's own change, a link shows the page as it is now, not a copy that was made before the change.
  
  Changes (Requests): in document mode, the answer to a POST, PUT, PATCH or DELETE that worked has the header `Clear-Site-Data: "prefetchCache", "prerenderCache"`, on both servers. The browser then lets go of the pages it made ahead, and of nothing else. An app with prerendering turned off, with client navigation or without pages does not send it.
  
  Changes (Requests): with client navigation, the pages fetched ahead are dropped after a posted form is answered, after a call of the typed client or an RPC call that changes something, after a `mutation()` that worked, by `refresh()` and by a switch of language. The next click asks the server for its page.
  
  **What to do:** call `dropPrefetched()`, new in `fyrqo/navigation`, after your own `fetch` that changes something. In document mode there is nothing to do.
  
  Changes (Pages): an app with the typed client or a mutation loads other `client code` than before, `at most 0.1 KB more` with Brotli.
- aadf510: Changes (Languages): prerendered pages with `routing: 'query'` or `'none'` keep their address in every language. Before,
  a reader of Spanish who opened `/about` was moved to `/about.es.html`. The language switch did not change
  the page there, the reload after it ended on a 404, and so did that link for readers of another language.
  
  - The address stays `/about`. The language switch, a reload, links and shared links work, on Fyrqo's
    servers and on static hosts, with and without the client router. An old link to `/about.es.html` opens the
    page in the reader's language.
  - Fyrqo's own servers (Bun, Node, Deno and Rust) send the file in the reader's language. The address, the
    cookie and `Accept-Language` decide as for a rendered page, and the response has the same `Vary`. Before,
    they sent the source's file to everybody.
  - With `none`, `setLocale` adds no entry to the browser's history: the address is the same.
  - The 404 page of a static export built with the Rust runtime has no language script any more.
  
  **What to do:** nothing in most apps. A CDN in front of Fyrqo's server has to respect `Vary` for these pages, as
  it does for rendered ones. If you wrote the hash of the language script into a Content-Security-Policy
  yourself, write the new one: the script changed.
- 97e68aa: Client navigation asks once for the page of a link that is clicked as soon as it is pointed at. Before, the page was fetched a second time for later.
- a467cb4: Your own Durable Object in a Rust Worker reaches the Worker's bindings through `fyrqo::Ctx::detached()`, and in the `#[fyrqo::export]` functions it calls, also when it is the first to run in its isolate. Until a request had come, there were no bindings and no variables.
- 93d9752: Fyrqo reads your code with oxc-parser 0.163 and draws link preview images with satori 0.67.
- f3f896d: `rules` in `fyrqo.config.ts` takes the keys of your plugins: `rules: { '/shop/**': { tenant: 'eu' } }`. Until now the config refused them as unknown options, though a route file could set them. `defineConfig` knows the keys of the plugins it lists, with their types. A service that leaves a plugin out (`excludePlugins`) inherits the rules without its key.
- 428041d: The built server runs exactly the plugins and options that `fyrqo.config.ts` gives. The build takes the list with everything that decides about it: the spread that comes last, constants, and whatever may change the options, such as `options.strict = true` or `rules.deny('/admin')`. It follows your app's functions for this. Packages are not read. A call that gives a package's function something the list uses runs on the server too, and so does `import 'reflect-metadata'`.
  
  Changes (Build): a build may stop, with the line and what to write. This happens when the source does not show which list of plugins counts: a function around the config (`withLogin(defineConfig({ … }))`), an object of another file spread after `plugins`, a condition around `plugins`, or `config.plugins.push(…)`. Before, such a server could run other options than the config gave, or a build failed without saying where. A config file without `export default` is an error too. None of its options counted.
  
  **What to do:** write the final list in the object that is exported, after any spread.
  
  Changes (Servers): a server starts only with the plugins it was built with. The list runs again when the server starts, with the server's environment. If it gives other plugins there, the start stops and names them.
  
  **What to do:** set the variables that the list reads for the server too. `process.env.NODE_ENV` in the list keeps the value it had in the build.
  
  Changes (Servers): checks in the config run on the server too, when they are about something that the list of plugins uses: `if (!secret) throw new Error('Set SECRET')`.
- b114233: Changes (Pages): Prismora's elements work in a production build with `securityHeaders({ preset: 'strict' })`, which every new app has. They are built with Lit, which makes a Trusted Types policy named `lit-html`. The strict preset allows only the policy `fyrqo`, so the browser stopped the elements, and dev showed nothing because it sends no such list. `bun create fyrqo --with prismora` and `fyrqo add prismora` now put `lit-html` and `prismora` on the list.
  
  **What to do:** in an app that has Prismora already, run `fyrqo add prismora` once.
  
  `fyrqo build` warns when a library or your own browser code makes a Trusted Types policy that your Content-Security-Policy does not allow. The warning names the policy, the file and the line to add. An app that uses Lit in another way sees it too: add the name to `csp: { 'trusted-types': [...] }`, and keep `fyrqo` there.
- 97e68aa: The progress of a client navigation shows until the page is there, also when the router leaves the page to the browser: when its request failed or stalled, or when a new version of the app is out. Before, `data-nav` went away while the browser still waited for the page, as if the click had led nowhere.
  
  Changes (Pages): when client navigation leaves a page to the browser, `navigation.state` stays `loading`, `<html>` keeps `data-nav`, and a `+loading` page stays in place until the browser has the page. When a file comes instead of a page, they end after 30 seconds, or with the next navigation.
- 27c5926: Changes (Servers): a file of `public/` is served, whatever `backend.routes` lists. A server for `/api` alone answered 404 for a file without an ending (`apple-app-site-association`) and for an `.html` one (`google1a2b3c.html`). Both runtimes. Where a dynamic page of the build has the address as well (`[...path]`), such a file still counts as that page, and the lists decide.
- b114233: Register the service worker of `pwa` under `securityHeaders({ preset: 'strict' })`, which every new app has: it goes through the `fyrqo` Trusted Types policy, which accepts the address of that worker and no other. Apps with `pwa` and the strict preset work offline from the next build on. With a `trusted-types` list of your own, keep `fyrqo` in it.
  
  `bun create fyrqo --with pwa` and `fyrqo add pwa` now set an icon too, `public/favicon.svg`, with `@resvg/resvg-wasm` as a dev dependency: browsers offer to install an app only when it has one.
  
  Changes (Apps): the build warns when `pwa` has no icon.
  
  **What to do:** run `fyrqo add pwa` again in an app made before. Or set `icon`, or `pwa: { display: 'browser' }` for an app that only has to open offline.
  
  Changes (Apps): an app with a PWA has another inline script to register its worker (`<script>if("serviceWorker"in navigator)…`).
  
  **What to do:** nothing. If you wrote its hash into a Content-Security-Policy yourself, write the new one.
  
  A page whose text shows something like `(//[a-z])` no longer stops the worker from installing.
- 05d8777: Checking a value takes time in proportion to its size, also with a recursive schema, on both runtimes. A branch of `anyOf`, `oneOf` or `not` stops at its first issue, and each `$ref` looks at a value once.
  
  - A value may hold 64 lists and objects inside each other. The limit counted steps through the schema before, so a recursive union ended after about 16 levels.
  - A value that goes on deeper is refused with `Schema depth exceeded`, also where `not` or `oneOf` looks at it.
- a01fc8b: Let requests, streams and WebSockets in flight finish when a stop signal comes more than once. With several workers,
  a service manager that signals every process (systemd does by default) no longer ends them in the middle of an answer.
  At a terminal, a second Ctrl+C still ends the server at once, now with every worker, and on the Rust server too. The
  exit code is then 130.
  
  `fyrqo start` waits for its servers however often it is signalled.
  
  Changes (Rust): when a Rust server fails, `fyrqo start` exits with that server's exit code instead of 0.
  
  **What to do:** check scripts that relied on 0.
- 8908bb7: However a request ends, both servers now send the same answer: with the headers and cookies the app set through `ctx`, and with nothing of an answer whose place it took.
  
  Changes (Rust): on the Rust server, an error or a redirect that `handle` throws after `resolve` goes out with the headers and cookies that the hooks, the loaders and the handler set, as on the TypeScript server. Until now they were lost. After `resolve`, `ctx.locals` in `handle` has what the hooks added, too.
  
  Changes (Requests): on the TypeScript server, a redirect or a JSON error in place of a page (thrown by an `after` hook, or by `handle` after `resolve`) has no `Content-Type: text/html`, `X-Accel-Buffering` or `Cache-Control` of that page any more.
  
  Changes (Pages): an error page always has `Cache-Control: no-store`, on both servers. Until now a `Cache-Control` that the loader of a layout around it set won, so a cache could keep the error.
  
  Changes (Rust): the short texts of the Rust server, such as the one that refuses a form of another site, and those that a crate sends with text() have `Content-Type: text/plain;charset=UTF-8`, as on the TypeScript server. They had none.
  
  Changes (Rust): an answer of the Rust server with such a short text names `accept-encoding` in its `Vary` header, as every text that may be compressed does.
  
  Changes (API): on the TypeScript server, the 405 of an endpoint has no `Cache-Control` from the `cache` of its rules any more, as on the Rust server. So nothing in front of the app keeps it.
  
  Changes (Servers): a `Cache-Control` for pages in the config's `headers` is also on their 304 answers, and on the TypeScript server on the answers to `HEAD`. They said `no-cache`.
  
  Changes (Servers): on the TypeScript server with the etag plugin, an answer made with json() has its `ETag` also when the app set a header or a cookie for it. So a client that has the answer already gets a 304.
  
  Changes (Servers): on the TypeScript server, an answer made with json() for which the app set a header or a cookie goes out without `Content-Encoding` when it is only a few bytes long. Compressed, it was longer.
- 591053f: On the Rust server, a `fetch` with `signal: ctx.request.signal` now ends when the visitor leaves in every request, also in one that itself runs to its end. It fails with an `AbortError`, as on the TypeScript servers, and that is not reported as an error of your app.
- 591053f: Changes (Rust): the Rust server no longer stops a request that may change something when its visitor leaves, over HTTP/1.1, HTTP/2 and HTTP/3. Before, a closed tab or a double click could end an action between two writes. Now such a request runs to its end, as on the TypeScript servers. `GET`, `HEAD` and `OPTIONS` requests without an `Idempotency-Key` still end with their visitor, and so does a request that still waits in `server.queue`.
  
  **What to do:** if you want a limit for a handler, give its route a `timeout`. A request with an `Idempotency-Key` is no longer cut with a `504` after `server.limits.requestTimeout`, which is the time to receive a request.
  
  - A body that breaks off no longer counts as "no body", so a handler with an optional typed body does not run on it. A body that takes longer than `requestTimeout` gets a `408` instead of a `500`. Neither is reported to `handleError`.
  - A graceful stop waits for these requests too, within `server.shutdown.timeout`.
  - One connection runs 200 of them at once at most. More wait for a free place.
- f3f896d: Changes (Build): `fyrqo build` stops at a page and a layout that has no component, with `has no component` and what to write. Such a file was built until now, and the server answered 500 where it was drawn. Where your app can do without the component, the build warns and goes on: at a page whose `loader`, `action`, `guard` or `before` can answer for it, with a redirect for example, and at an error page or a not-found page, for which the server sends its plain one. `fyrqo dev` warns at all of them, and `fyrqo check` lists them.
  
  **What to do:** give each file the build names its default export. A layout that is there for its `rules` or its `guard` alone returns its children: `export default ({ children }: LayoutProps) => children`.
  
  A `+loading` without a component stops the build with the same message, and one in a folder without pages no longer stops it.
- d8e8229: Apps that build at the same time each take their own Rust module. All projects share one cargo folder (`rust.targetDir`), and the addon, the Wasm module and the Rust Worker had the same file name there for every project. With `fyrqo build --all --parallel=2`, or with two checkouts on one machine, an app could be shipped with the Rust functions of another one. The files now have a name of their own for each app, as the server binary has.
- 70f9a0b: Changes (Rust): on the Rust runtime, a constant of a module is made once, as on the TypeScript runtime, and not again wherever it is read. `const STARTED = Date.now()` is the same time on every request. An object in a constant is one object, so `PRODUCTS.indexOf(PRODUCTS.find(…))` finds it. A module's constants are made in order when a request first uses the module, after those of the modules it imports. One that can't be made throws its error for everyone who uses the module.
  
  **What to do:** move a value that has to be new each time, such as `const today = new Date().toISOString()`, into the function that uses it.
  
  A lookup in a long table no longer copies the table. The plain values in the setup of a store are made with the store.
- 70f9a0b: Changes (Rust): on the Rust runtime, a function that calls itself too deep is a `RangeError`, as in JavaScript: that request ends with a 500, or your `catch` gets the error, and the server goes on. There is room for about as many calls as in JavaScript, and in a Rust Worker for more than a thousand.
  
  Changes (Rust): on the Rust runtime, a value you keep in the session, send to a job or pass to a `rust:` function may be nested 100 levels deep. A deeper one is a `RangeError`.
  
  **What to do:** keep deeper data as text, `JSON.stringify(tree)`, or as a flat list whose items name their parent.
  
  Changes (Rust): in Rust code, `Value::Array` and `Value::Object` hold a `fyrqo::js::List` and a `fyrqo::js::Object`. They read like the `Vec<Value>` and the `IndexMap<String, Value>` they were.
  
  **What to do:** make them with `Value::array(…)`, `Value::object(…)` or `.into()`. A `match` that names every variant of `Value` needs arms for the new `Value::Error`, `Value::Url` and `Value::Children`. Where a value may be nested very deep, call `value.json_tree()`, which gives an error, instead of `to_json_value()`, which panics.
  
  An `async` function that awaits itself and a component that renders itself compile to Rust now.
- d8e8229: On the Rust server an `Err` of a Rust function is an unexpected error, as it is on the TypeScript server. The visitor gets a 500 that says "Something went wrong", and the text goes to the log and to `handleError`. Until now the Rust server sent the text to the visitor, and told neither the log nor the hook. This is so for `#[fyrqo::api]` endpoints and for `#[fyrqo::export]` functions that a loader, an action, an endpoint or a channel calls.
  
  Changes (Rust): on the Rust server `Err("No such item".into())` no longer reaches the visitor, and `e.status` of such an error is `undefined` in a `catch`, where it was 500.
  
  **What to do:** for something the visitor should hear, return it as a value (`Ok(None)`) and answer with `throw error(404, 'No such item')` in the `+server.ts` or the loader. [Errors of a Rust function](https://www.fyrqo.com/docs/rust-backend#errors-of-a-rust-function) shows it.
- 8908bb7: `ctx.platform` in a Rust function is the same where the TypeScript runtime calls it (Bun, Node and Deno, and `fyrqo dev`) as on the Rust server.
  
  Changes (Rust): `ctx.platform.sleep(ms).await` in a Rust function that TypeScript calls ends after that time. It never ended, and so the request got no answer.
  
  Changes (Rust): `ctx.platform.env(name)` in a Rust function that TypeScript calls has the variables of `process.env`, those of a `.env` file too. It was always `None`.
  
  Changes (Rust): work that a Rust function hands to `ctx.platform.wait_until` runs after the answer when TypeScript called it, and a server that is told to stop finishes it first. It was dropped without a word.
  
  Changes (Rust): where the Rust functions run as WebAssembly (Cloudflare, Vercel's Edge runtime), work handed to `ctx.platform.wait_until` is done before the call ends. If it waits for a timer, a request or a store, the call fails and says so, as a function that waits itself does. It was dropped too.
  
  When the server cannot load the file with the Rust functions, for example because it was built for another system, the error says why. It said that the file was missing.
- d8e8229: Rust functions keep answering on Cloudflare and Vercel's Edge runtime, where the TypeScript server runs them as WebAssembly. A panic ends the call it happened in and no other one: the next call gets a new module. The error names the function, the place and the reason, where the log had `RuntimeError: unreachable`. Crates that use JavaScript work there, such as `chrono` with `Utc::now()` or `fyrqo-worker` with `bindings!()`. Before, the build finished and then every Rust function answered 500. `ctx.platform.now_ms()` is the time, not 0. The guide lists [what a function has there](https://www.fyrqo.com/docs/rust-backend#as-webassembly).
  
  Changes (Rust): for the TypeScript runtime on these hosts, the build of a crate that uses JavaScript needs `wasm-bindgen-cli`, as the Rust Worker does. It names the version to install. When the crate imports something that is not JavaScript (C code, an operating system), the build stops and names that. A function that waits for a timer, a request or a store (`ctx.platform.sleep(…).await`) fails with an error, where it kept the Worker busy until the host ended the request.
- d8e8229: The build finds every function of your crates that has one of Fyrqo's attributes. Until now some of them were left out without a word, and the endpoint, the hook or the queue's consumer was missing from the app. These no longer hide a function:
  
  - a quote as a character (`'"'`), a raw text that ends in a backslash (`r"C:\"`) or a comment in a comment, anywhere above it
  - another attribute with brackets in it, such as `#[doc = "see [x]"]`, or `#[cfg_attr(not(test), …)]` around it
  - a name you import: `use fyrqo::api;` and `#[api(GET, "/items")]`
  - `unsafe`, `const` and `extern "C"` functions, a function called `r#type`, and an export that is not `pub`
  - a module written inside a file, `mod items { … }`
  - a name that JavaScript keeps for itself, such as `delete`
  - a `Cargo.toml` with a list before the package's name, a `[lib] path`, and any pattern in the workspace's `members`
  - a crate that yours uses by `path`, without being a member of its workspace
  
  What cargo does not compile is left out: a function under `#[cfg(…)]` for another system, or for a feature that is off. So a function can be written twice, once with `#[cfg(target_arch = "wasm32")]` and once with `#[cfg(not(target_arch = "wasm32"))]`, or be left out of a build for Cloudflare. A feature is on when the crate has it by default or when another crate of the app asks for it. A crate with a `[lib] name` works too.
  
  The fields of a struct are read to its end too, also when an attribute in it holds a `}` or a `]`, such as a pattern to check. The endpoint's contract lost fields there.
  
  Changes (Rust): a build stops, with the file and the line, when one of Fyrqo's attributes stands on something it can't use. Examples are `#[fyrqo::codec("…")]` on a struct that is not `pub`, `#[fyrqo::before]` on a function that is not `pub async fn`, and any of them in the body of a `macro_rules!` macro. It also stops when cargo compiles one that the build could not find, in an `include!` file for example. Until now the app was built without it. `fyrqo dev` shows the message on the page, and goes on when the mistake is corrected.
  
  **What to do:** write the function as the message says, or remove the attribute.
  
  Changes (Rust): a crate that yours uses by `path` is part of the app. Its functions and hooks can be imported from `rust:`, its codecs are used, and on Cloudflare its cron and queue handlers run. Its endpoints are served when it is in a folder below `backend.crate`. The build names an endpoint in any other crate, which the app does not serve.
  
  **What to do:** remove the attribute from a function there that this app should not have, or put it behind a feature that only the other app turns on.
- 8908bb7: The Rust build takes files whose paths differ only in characters that a Rust name cannot have: `src/routes/日本/+page.tsx` next to `src/routes/+page.tsx`, a folder `[id]` next to `id`, or `a-b.ts` next to `a_b.ts`. It stopped in cargo, with `the name … is defined multiple times`.
- 428041d: A Rust build compares the two halves of each plugin. A hook that only the TypeScript half has does nothing on the Rust server, and nothing said so.
  
  Changes (Rust): a Rust build may stop. This happens when the Rust half of a plugin has no `before` and the TypeScript half has one, because the Rust server would let through what the plugin refuses. It also happens when nothing in the Rust half reads the plugin's rule. `fyrqo dev` and `portable: true` stop for the same reasons.
  
  **What to do:** write the hook in the `impl fyrqo::Plugin` of the Rust half: the message names it. Check a Rust half that you copied from the plugins page. The page left out `before` and `after`, and now prints both halves of the example in full.
  
  - Any other hook that only the TypeScript half has is a warning.
  - A Rust half whose hooks the source of your crate doesn't show is a warning too, with the hooks to check: its type comes from another crate, or a macro writes its `impl`.
  - A plugin without a Rust half is still a warning, which now says when the plugin has a `before`.
- 70f9a0b: Changes (Rust): on the Rust runtime, `error(status, text)`, `notFound(text)`, `redirect(to, status)` and `new Error(text)` use their default for an argument that is `undefined`, as on the TypeScript runtime. `redirect('/new', moved ? 308 : undefined)` answered with a 500.
  
  Changes (Rust): on the Rust runtime, `json(undefined)` sends an empty body, not `null`, as on the TypeScript runtime. `1 ** NaN` and `1 ** Infinity` are `NaN`, `Math.min(0, -0)` is `-0`, `xs.slice(1, null)` is empty, and a promise is equal to itself (`===`).
- 70f9a0b: Changes (Rust): `fyrqo build` for the Rust runtime stops with `Only imports, exports, types and declarations are portable at the top level of a module` where a module runs a statement when it is loaded: `PLANS.push(free)`, `setup()`, a loop, an assignment, `if (!KEY) throw …`. So does the import of a package that names nothing (`import 'dotenv/config'`). The Rust build left such code out without a word, and the app answered with other values than on the TypeScript runtime.
  
  **What to do:**
  
  - Give a constant its whole value where it is declared: `const PLANS = ALL.filter(…).map(…)`, or `const PLANS = makePlans()`.
  - Call a function that has to run once in `onStart` of `src/hooks.ts`.
  - Put code for the browser into `onMount` of an island. A custom element goes into `elements` of `fyrqo.config.ts`.
  
  What is nothing for a server to do builds as before: a style sheet, a branch that only browsers or `fyrqo dev` take (`if (typeof window !== 'undefined')`, `if (process.env.NODE_ENV !== 'production')`), a line for the log, and what an island's file, or one that only such files import, does with packages alone (`Chart.register(…)`). A module of yours can be imported for its constants (`import './setup'`). An app on the TypeScript runtime sees all this only with `portable: true`.
- c29ef1c: Saved state survives Back, other tabs, slow storage and undo.
  
  Changes (State): the storage of a store's `persist` gets one write at a time, and the next one holds the newest state. If a storage of your own counts or logs each `set`, it sees fewer calls. When the visitor leaves the page, the waiting write starts at once.
  
  Changes (State): with `history()`, loading a saved copy is no step any more, and a step goes back over the fields it changed only. The first undo after opening a page could empty a document and save the empty one.
  
  Changes (State): a field of a store that changes right after the page starts counts as changed. `$commit(saved)` takes the state that you sent, so what was typed while the request ran stays unsaved, and leaving the page still asks. Use it like this: `const sent = form.$snapshot(); await api.save(sent); form.$commit(sent)`. `$commit()` works as before.
  
  Changes (State): a `resource` with a fixed `key` and a changing source fetches again, and development says what to write. With `cacheKey` it keeps a result and a saved copy for each value of the source. It showed the first value's result for all of them.
  
  Changes (State): `$ready` of a store waits for a `schema` that answers with a promise. Its values arrive with it.
  
  **What to do:** in a loader or an action that uses a `session` store with such a schema, wait for `$ready` before you read the store. The session is saved only when the values changed.
  
  Changes (State): an app with a store loads other `client code` than before, `at most 0.2 KB more` with Brotli.
  
  - **Back and forward.** A store whose page the browser kept reads its saved copy again when the page is shown, with every storage and whatever `sync` says. A wizard in session storage lost the answers of its next page when the visitor went back and corrected something.
  - **Several tabs.** A change from another tab, the server's values and the saved copy no longer count as an edit. With two tabs open, quick changes to a list or an object could be undone by the other tab, and each page load saved the store again. A field that holds `NaN` is saved and sent once, not after each change of another field.
  - **Several server instances.** An `app` store with `sync` and `persist` no longer sends the copy it reads at its start to the other instances as a new change, which could take back what they had just changed.
  - **A schema that answers with a promise.** What it lets through is no edit: it isn't saved again, sent to other tabs or counted as an unsaved change. The last of two quick changes from another tab stays, and an early edit no longer replaces the rest of the saved copy.
  - **A store that ends early**, before its copy was read, still saves what was changed, together with the rest of the copy.
- 4494a6d: A schedule runs once per due time on serverless hosts, also when each call of the host's scheduler reaches a new instance. A call makes up a run missed in the last hour only where all instances share the queue's locks: with `jobs.driver: 'database'`, or a `JobQueue` of your own.
  
  Changes (Hosts): with the job drivers `memory`, and `cloudflare-queues` without `data.db`, a call of the host's scheduler starts only the schedules that are due in the minute it comes. A run whose call comes late is left out.
  
  **What to do:** use the `database` driver when such a run must not be left out.
  
  Changes (Hosts): on Cloudflare Workers, all schedules share one cron trigger in the generated Wrangler config, instead of one each. The next deploy replaces the old ones, there is nothing to change. Crons of your own start schedules only where the jobs' locks are in a shared database: the jobs' trigger fires in the same minute.
- d207578: Changes (Build): the check that keeps server-only modules out of the browser also follows files that only have `export * from`,
  when the `package.json` has `"sideEffects": false`.
  
  **What to do:** when a build stops now, it names a module that was part of your browser code before. Fix the import it
  shows, and replace any secret written in that module.
- a467cb4: Stored sessions (`store: 'kv'` or a store of your own) keep the changes of requests that come at the same time. Before, the slower of two requests lost its change without a word, for example a cart entry added while another tab saved a setting. A `regenerate()` could be lost the same way: the sign-in answered 200, but without the new cookie. Now each request applies its own changes, the keys it set or deleted, to the newest stored data, and its `regenerate()` or `destroy()` happens whatever others have written, on both runtimes.
  
  - A change that comes after another request ended the session is still not kept, so a session that ended never comes back. The log now says so.
  - A request waits at most five seconds for another one that writes the same session.
  - When the store fails to prolong a session that the request did not change, the request goes on and the log says so once. Before, it was a 500. A changed session that cannot be stored is a 500 as before.
  
  Changes (Requests): when sessions are kept on the server (`store: 'kv'` or a store of your own), of two sign-ins at the same moment (a double click) each answer now has a session of its own. The first one holds the values of the old session too, the later one only what that request set. Before, the answer to the later one had no cookie. A visitor who was signed in before and signs out stays signed out, also when a slower request gives the session a new id.
- a467cb4: What one request does for others too no longer hangs on that request. A host can end a request while others wait for its work: a Worker does so half a minute after the visitor left, or when the CPU time is used up. This concerns a page with `revalidate`, `init`, `onStart`, the tables of the `database` job queue, and the messages of a channel over SSE with `realtime: 'isolate'`. On the TypeScript runtime, those who waited got a 500 or a 503, and so did every later visitor until the isolate ended. Now one of those who wait does the work again, on both runtimes.
  
  - A request waits at most 30 seconds for a page that another one renders for the cache. Then it renders the page itself.
  - With `realtime: 'isolate'` on a TypeScript Worker, a handler that waits for something (a `fetch`, a store) now runs to its end. Before, it was cut off when the message had been taken.
  - With `realtime: 'isolate'` on a Rust Worker, messages that one connection sends at the same time over SSE are all handled, in their order. Before, the second one got a 500.
  - On a Rust Worker with a `PubSub` of your own, messages to the other instances go out again after the host ended a request that was sending one. Before, none did until the isolate ended.
  
  Changes (Hosts): on a host that ends requests (Workers), `init` and `onStart` can run a second time in the same isolate, when the host ended the request that ran them.
  
  **What to do:** write them so that a second run does no harm, as after a failure.
- 755e5d0: Changes (Servers): a client that stays silent loses its connection after the limits of `server.limits`, on Bun as on Node, over HTTP/1.1, HTTPS and HTTP/2. Your handlers may take as long as they need, and a stream may be silent: neither is cut.
  
  - **On Bun,** `keepAliveTimeout` (5 seconds) holds for every connection without a request. Before, it held only until the first request. `requestTimeout` (60 seconds) is new there. It is the longest pause in the middle of a request's body, and less than 16 KB a second counts as a pause.
  - **On Bun, the admin port** (`server.admin`) has the same limits. A CPU profile of more than 10 seconds is no longer cut off there.
  - **On Node over HTTP/2,** a connection without a request closes after `keepAliveTimeout`, and a body that stops halfway is given up after `requestTimeout`.
  - **On Node,** a `headersTimeout` or `requestTimeout` under 30 seconds ends in time. Before, Node looked every 30 seconds.
  
  **What to do on Bun:**
  
  - Behind a proxy or load balancer, set `server.limits.keepAliveTimeout` higher than the time it keeps its connections open, for example to 75 when it keeps them for 60 seconds. Otherwise it may send a request just when the server closes the connection. A server on Node has always needed this.
  - If your visitors upload over slow lines, raise `server.limits.requestTimeout`.
  
  Bun takes up to 255 seconds for each.
- 8651940: Changes (Pages): a handler next to a spread or inside it (`<div {...rest} onClick={open}>`) now behaves like one that stands alone. The handler of the inner element runs first, and `event.stopPropagation()` in it keeps the outer ones from running, so a "Delete" button in such a card no longer opens the card too. Handlers in a spread now need their element in the document, as all others do, and run after listeners you add yourself with `addEventListener`.
  
  `onTouchStart` and `onTouchMove` attach to their element everywhere, so `event.preventDefault()` in them holds back scrolling. Such a handler can delay scrolling on its element. If you only want to follow a finger, use `onPointerDown` and `onPointerMove` with the CSS property `touch-action`.
  
  Handlers also run in elements you put into an open shadow root. In development, a live update no longer makes a click run its handler twice on pages that stream.
- 4494a6d: `ctx.kv`, `ctx.db` and named stores that share a SQLite file no longer hold up the whole server while one of them writes. A write that meets an open transaction waits for its turn, at most five seconds as before, and other requests go on meanwhile. `ctx.kv` reads don't wait, now on the Rust runtime too. Several processes can open a new file at the same moment.
  
  An expired `ctx.kv` key stays in the file until a later write removes it; `get` still answers `null`. A `ctx.kv` write made inside a `ctx.db` transaction on the same file fails after five seconds, as before (`database is locked`). Make it after the transaction, or give `ctx.kv` a file of its own.
  
  When SQLite ends a transaction itself, on a full disk for example, `ctx.db.batch` and `ctx.db.transaction` now report SQLite's own error ("database or disk is full") instead of the failed rollback after it.
- 755e5d0: With `compression()`, a streamed answer gives every piece as it comes. Some pieces of a stream may be empty: an AI model's answer may have them before its first word and at its end. Before, two empty pieces in a row stopped the answer there, and it never ended.
- 97e68aa: Client navigation works under the strict preset of `securityHeaders()`, which every new app has. Pages with islands, streamed content, stores, JSON-LD or a script of their own open in place, by a link and after a form. Before, Trusted Types stopped the router halfway: a link ended in a full page load, and after a form the page before stayed on screen under the new address, or the new one came without working buttons. A language switch in an app without client navigation stopped the same way, with a page in two languages.
  
  A page that cannot be put in whole is loaded by the browser. After a form that is the page the form led to, so nothing is sent twice.
  
  Changes (Pages): with client navigation and a policy that has `'strict-dynamic'`, a page with a script without the page's nonce opens by a normal page load, and the browser decides on that script. So does a page with a script of its own that has a nonce when the page on screen has none, as a prerendered page: before, the browser refused that script. A script with a nonce in a streamed part of a page runs now, too.
  
  **What to do:** give your own scripts the nonce (`cspNonce: true`, then `nonce={ctx.nonce}`) if such pages should open in place.
- 97e68aa: With client navigation and `css.split`, the browser no longer works out the style and layout of the page you leave with the style sheets of the next one. A page with a scrolling box around a custom element did that on every click, for nothing.
- f3f896d: `createContext({ route: '/blog/[slug]', params: { slug: 'hello' } })` of `fyrqo/test` now fits a loader, an action or an endpoint that names its route (`RequestContext<'/blog/[slug]'>`): `params`, `search` and `locals` have the types of that route. TypeScript refused such a call until now.
- aadf510: Save, Approve and Reject work in the browser on the local translation editor (`i18n.editor`). They
  were answered with "Forbidden".
- 8fd6170: Changes (Rust): with `profile({ heap: true, cpu: true })`, `/_fyrqo/profile?cpu` answers 501 on the Rust server, where the two profilers could stop each other and the server with them.
  
  **What to do:** build with one of the two at a time.
- 755e5d0: Changes (Servers): on Node, an answer that goes out before the request's body was read no longer blocks the connection. The server reads the rest of the body, drops it, and answers the next request. Before, a refused upload (a 401 or a 404) left the next request on that connection without an answer, and a proxy in front showed a 502. When more than 10 MiB are left, the connection ends after the answer.
  
  What changes in an app on Node:
  
  - **Work after the answer** (`ctx.defer`, a `background` hook) that begins to read the body gets an error that says so. On Bun and Workers it was so already.
  - **`request.body.cancel()`** no longer closes the connection.
  - **An upload that the client breaks off** fails with the reason of `request.signal`.
  
  **What to do:** look at work that runs after the answer (`ctx.defer`, a `background` hook) and reads the request's body. It can finish reading a body it has begun to read, but it can no longer begin to. Read the body before you answer, and give that work what it needs.
- d207578: Vercel ISR (`vercelAdapter({ isr })`) stores normal pages. Before, a page that set neither `revalidate` nor `cache`
  answered 503. Only `Cache-Control: private` and `no-store`, a cookie, an answer that is not HTML and a status other than
  200 are refused, and the function's log names the page and the reason. Work a stored page defers runs before the function
  ends.
- ae9f5c1: Changes (API): with `api.version`, an endpoint keeps the rules written for its own path when a header or the default
  version picks it. `/v2/users` answers a request for `/users` with `Api-Version: 2`. The config's `rules`, `rateLimit`
  and `headers` for `/v2/users` (or `/v2/**`) now hold for that request too, next to those for `/users`, on both
  runtimes. A rate limit counts all requests to the endpoint together, and a CORS preflight for `/users` gets the CORS
  written for the path of the default version.
  
  **What to do** in an app with `api.version`: read your rules for versioned paths once more. Requests that name their
  version in the header, or not at all, can now get a 429, a `bodyLimit`, a `timeout`, `Cache-Control`, CORS or a
  header from a rule for a versioned path. When rules for both paths set the same thing, the one written last wins. A
  rule for `/users` alone still does not hold for a request to `/v2/users`: write it for the versioned path.
  
  `ctx.route.id` is there in `handle` too: the route that will answer (`/v2/users` for both addresses, `/blog/[slug]`
  behind any locale prefix), or `null` for a 404. Use it, not `ctx.url.pathname`, to decide by endpoint. A test that
  makes a `HookContext` by hand needs a `route`.
  
  On the Rust runtime, a malformed parameter (`/users/%E0`) of an endpoint that the version picked is a 400, as on the
  TypeScript runtime. It was a 404.
- 755e5d0: Changes (API): what a channel's connection keeps in the memory of a TypeScript server has a limit in both directions. `realtime.maxQueuedBytes` (1 MiB) now also counts the messages that wait for your handler. Above it a WebSocket is closed with code 1008, and a POST of an SSE client gets a 429. The client reconnects in both cases. The order of the messages stays.
  
  On Node, a WebSocket that is closed gets the reason with the code, and the last messages arrive before the connection ends. When several pings of a client wait, only the newest gets an answer.
  
  **What to do:** if your clients send many messages at once to a slow handler, raise `realtime.maxQueuedBytes`, or make the message an RPC and send the next one after its answer.
- 637c84a: On Node, `server.limits.bodyBytes` may be no whole number (`0.1 * 1024 * 1024`) for WebSockets too.
- 535aa55: The native Rust WebTransport listener limits what a client can hold before the app admits it. It has one `handshake_timeout` for everything from its first packet to its open stream, and 64 KiB in seven streams at most. Then the listener closes the connection.
  
  Changes (Rust): `max_sessions` of the native Rust WebTransport listener counts connections, from their first packet to their end, so one that has no session yet, or whose `leave` still runs, counts too.
  
  **What to do:** raise it if you had set it to the exact number of visitors.
  
  An admitted client can have 1 MiB of messages waiting for a slow handler, and the rest waits at the client. When a client goes away or the listener stops, the messages that have arrived still have as long as a handshake to be handled, and then `leave` runs. Before, a handler or `leave` could be cut off in the middle.
  
  A client that ends its stream still gets the answers to its last calls, from the listener and from `fyrqo_server::webtransport::serve` in a host of your own. `serve` then returns `Ok`. It used to be an `UnexpectedEof` error.
  
  `Listener::run` returns an error when its socket fails. It used to panic.
- 4494a6d: `ctx.files` in a folder (`driver: 'fs'`) replaces a file as a whole, on both runtimes. A reader gets the old file or the new one. A write that fails, on a full disk for example, changes nothing. Of several writes of one file at once, the last one stays, with its type.
  
  Changes (Data): a file that `ctx.files` replaces is a new file on the disk. It has the default permissions and owner of the server, it takes the place of a symbolic link instead of following it, and the disk needs room for both versions for a moment.
  
  **What to do:** when other programs read these files, let the server's `umask` give them access.
  
  Files are written in `.fyrqo-meta/tmp` first, and what a crash leaves there is removed an hour later.
  
  On the Rust runtime, `ctx.files.get` of a name that only a folder has is `null` instead of an error, and `list` follows links to folders, both as on TypeScript.
  
  The file checks of `fyrqo/test/drivers` and `fyrqo::data::conformance` cover this, so a driver of your own may fail the new "a file is whole while others write it". Such a driver writes to a temporary name first, then renames.
- a01fc8b: Changes (Servers): a built TypeScript server runs one process per core, and each has its own memory. When it starts more than one,
  it now names everything your app keeps there, with the setting that shares it: also idempotency keys, webhook deliveries
  that `verifyWebhook()` has seen, sessions with `store: 'kv'`, a SQLite database without a file, and stores with
  `scope: 'app'`. Before, it named only the response cache, `ctx.kv`, rate limits, channels and jobs.
  
  **What to do:** if your app has a route with `export const idempotent`, or receives webhooks, share `ctx.kv` between the
  processes: `data: { kv: { driver: 'sqlite', path: 'state.db' } }` in `fyrqo.config.ts`, and `{ store: ctx.kv }` in
  `verifyWebhook()`. Until then a retry that reaches another process runs again, and a copied delivery passes there.
  
  The start no longer warns about a driver that you brought yourself in `src/hooks.ts`.
- 221bb2d: Changes (State): an effect that only writes runs once. An effect that changes `reactive` state, calls `run` of a `mutation` or calls `$undo()` no longer follows what it writes, so an effect that saves on change sends one request per change. It runs again for what it reads.
  
  **What to do:** read a value in the effect if it must follow it.

## 0.22.1

### Patch Changes

- f263e17: On the Rust runtime, the headers and cookies a `before` hook sets on `ctx` now go out also when the hook answers
  itself, as on the TypeScript runtime. Until now they were lost: a 401 went out without its `WWW-Authenticate`, from
  which the typed client learns what to send. A header the answer sets itself wins.
  
  If your app runs on the Rust runtime, look at the hooks that set a header or a cookie and then answer: the visitor now
  gets it.
- 6bcec48: A page or endpoint with `revalidate` that a guard protects is now cached by your server alone. Its answers say `Cache-Control: private, no-cache`. Before, they let CDNs and proxies keep one too. This holds for a `guard` or a `before` hook (the route's own, a layout's, the app's), a plugin with a `before`, and an endpoint that names a credential (`security`, `api.defaultSecurity`). The guard runs for every request, as before, and your server still answers from its copy.
  
  **What to do:** purge the CDN in front of your app once, when you deploy this version. If such an answer is for everybody, export the `cache` that `fyrqo build` and `fyrqo routes` print for the route. A PWA no longer keeps these pages for offline use, unless they say so with `cache`. A check in `handle` is not counted, so refuse the visitors of a cached route in a `guard`.
  
  The render that everybody shares is now the same in `fyrqo dev`, in production and on both runtimes. It has what plugins add to `ctx` with `derive`, and the host's part of `ctx.platform` (`env`, `waitUntil`, timers). It has nothing of the visitor who caused it: no header, cookie, address or `locals`. What you may notice:
  
  - `fyrqo dev` renders these routes without the visitor too. A page that reads a cookie or `ctx.session` now shows there what it always gave in production.
  - A plugin whose `derive` needs a visitor leaves the route uncached, and the log says so.
  - On the Rust runtime, what a loader, a handler or a method's `before` throws in this render is every visitor's answer, as on the TypeScript runtime. Before, the route was rendered a second time, for that visitor alone. So a check of the visitor in `route({ before })` belongs in the endpoint's `guard`.
  - A cookie, `private` or `no-store` that an endpoint sets through `ctx` keeps its answer out of the cache. Other headers it sets that way stay with the copy.
  - The `cache` of an endpoint no longer replaces a `Cache-Control` that its handler or a hook set with `ctx.setHeader`.
  - `ctx.platform.waitUntil` works in `fyrqo dev`.
- c5ac2db: An error page is drawn inside the layouts that let its visitor in. A layout with a `loader`, a `guard` or `before` hooks is drawn around an error page, and its `loader` runs, only for a request that it and the layouts around it let in. Both runtimes do the same.
  
  What changes in an app:
  
  - **A visitor whom a guard or hook of a folder refuses** gets the error page of a folder further out that lets them in. The status stays the same, and so does a redirect.
  - **An address that does not exist** below a folder whose layouts have a `loader`, a `guard` or hooks: who that folder lets in gets its `+404`. Everybody else gets the one above it. What a guard or hook answers, such as a redirect, is not sent. The headers and cookies it sets are.
  - **Each folder is asked for itself:** its guards and `before` hooks run as they would for a page in it, those of `src/hooks.ts` too, with the folder as `ctx.route.id` (`'/admin'`). So one request can run a guard more than once, for another folder each time. A guard or hook that refused the page itself is not asked again.
  - **The rules of the folder come first** at an address that does not exist: `rateLimit`, `bodyLimit` and `timeout`. Past one of them no guard or hook runs, and the answer stays a 404.
  - **A request that `handle`, a plugin or a `before` hook in `src/hooks.ts` refuses** gets an error page without layouts that have a `loader`, a `guard` or hooks. The same goes for addresses that do not exist in an app that has plugins with a `derive`, a `before` or a Rust half, because plugins run for routes only. The built-in plugins have none of these.
  - **When no layout lets the visitor in,** the error page at the root is drawn on its own, without layouts.
  - **An error page further out** is drawn with the `params` of its own folder: the loaders of its layouts get those, not the ones of the page the visitor asked for. At an address that does not exist, the error page gets them too: `params.team` in `teams/[team]`. There they were empty before. Who was let in gets the nearest error page with all the `params`, as before.
  - **Which folder is nearest** goes by the files, not by the URL: the error page of a group such as `(shop)` is not drawn for a page of another group. At an address that does not exist, a folder with a fixed name (`admin`) comes before one with a param (`[org]`), as in routing.
  
  **What to do:**
  
  - Give a layout that shows private data a `guard`, in the same file or in a layout above it. The `guard` of a page does not protect what the layouts around it load, and a layout with none of the three is drawn for everybody.
  - If a layout with public data (a menu, for example) should be around every error page, load that data in a component instead of the `loader`.
  
  On the Rust runtime, a page asked for in a locale that `i18n.pages` does not list for it is an address that does not exist, as on the TypeScript runtime: its 404 page is chosen by the address.
- a3fdd0b: A page or layout is no longer an island because of a function that its file imports. In 0.22.0 every imported function named `use…` made the component that calls it an island, also a plain helper such as `useTexts()`. An island's props are written into the HTML, so a page or layout that called one sent everything its loader returned to the browser. This release does not.
  
  - **Route files** (`+page.tsx`, `+layout.tsx`, `+error.tsx`, `+404.tsx`, `+loading.tsx`) are islands only for what their own source has: an event, a `ref`, a call such as `signal()`, or `'use island'`. This was so in 0.21.0 too.
  - **Other components** are islands for an imported hook only when it uses signals, a store or another reactive function of Fyrqo. A component of another file that a route file exports as its page or layout follows this rule too: if it is an island, it gets everything the loader returns. The build follows the import through your files, re-exports, tsconfig `paths` and packages. The browser build, both server builds, `fyrqo/vite`, `fyrqo check` and `fyrqo/test` give the same answer, and in dev an edit of the hook changes it at once.
  - **New warnings** in `fyrqo build`, `fyrqo dev` and `fyrqo check` name a page that calls a hook with state and a component whose hook could not be read. Both stay plain HTML. They also name a page or layout that comes from another file and is an island because of a hook, if its route has a loader.
  - **New lines in the log**, `island by hook: …`, name the components that only a hook makes islands: all of them in `fyrqo build`, and in `fyrqo dev` those that an edit adds.
  
  What to do: build once, and read the warnings and the `island by hook` lines.
  
  - **A page that must change in the browser** and gets its state from a hook needs `'use island'`, and its loader data is then sent to the browser. It is better to move that part into a component of its own and pass it only what it shows.
  - **A page or layout from another file** that the build names: return only what it shows, or move the interactive part into a smaller component. If this is meant, add `'use island'` to it, and the warning is gone.
  - **New islands.** A component that calls a hook with state as `cart.useCart()`, or a function that it imports under a hook's name (`import { cart as useCart }`), was plain HTML and is an island now. Its props are in the HTML from now on. The `island by hook` lines name it: pass it only what it shows.
  - **Islands that stay plain HTML now.** A hook that uses none of Fyrqo's reactive functions makes no island any more, also when it returns event handlers or a `ref`, or listens to the document. The same goes for a hook that takes its signals out of a `Map` or an `import()`. No warning names these components: add `'use island'` to one that has to work in the browser.
  - **A build that stops.** A component that is not a top-level function of its own, such as one inside `memo(…)` or an object, cannot be an island. If it calls a hook with state in one of the two ways above, the build now says "Declare interactive components as named top-level functions or arrows". Give it a name and a top-level function.
  
  If you deployed pages with 0.22.0 that call an imported `use…` helper, deploy them again and purge the cached copies.
  
  On the Rust runtime, and with `portable: true`, a component that is no island any more must be portable server code. If it is not, the build stops and names the line.
- f263e17: `localeRoute()` knows the locale of an address with a port, such as `http://acme.es:3000/gestion`, when `i18n.domains`
  names the host without one. The router already did. Both runtimes.
- 6bcec48: A cache store that fails or hangs no longer stops a page with `revalidate`. The page is rendered when the store gives no copy within a second. A copy is written after the answer is sent, and once a second at most, as Workers KV wants it. A failure is reported once, to `handleError` or the log, until the store works again.
  
  Each build now has its own copies. After a deploy nobody gets a page of the last build any more, whose scripts and styles may be gone. The first request for each page renders it anew. The same app built twice counts as one build.
  
  **What to do:**
  
  - A CDN in front of your app still keeps the pages of the last build. Purge it when you deploy.
  - A store of your own should let a copy expire after the `ttl` that `set` gets, in seconds. Otherwise the copies of earlier builds stay in it. In Rust, `CacheStore` has a new method for that, `set_with_ttl`. A store without it works as before.
  - With the copies in Workers KV, delete the keys under `cache:` once. No build reads those of earlier versions any more, and some of them never expire: all that the Rust runtime wrote, and those of a route that names only `tags`. New copies expire on both runtimes, after 30 days at the latest.
  
  The copies that the build renders (`prerender` with `revalidate`) stay in memory. They are no longer written to the store.
- ebd6c78: Client navigation: a click always changes the page. The page changes in the frame its animation begins with, and while a browser draws no frame (a covered window, a busy graphics process) the click seemed to do nothing until it drew again. After half a second the page now changes without the animation.
  
  A navigation also costs the browser less. The router wrote the language and the progress to `<html>` on every navigation, and each time the browser worked out the style of every element of the page being left. The language is written when it changes, and `--fyrqo-nav-progress` from the moment `data-nav` shows the navigation. If your own progress bar reads the variable without `data-nav`, set `navigation: { showAfter: 0 }`.
- c1623ad: `redirect()`, `error()`, `notFound()` and any other `Response` answer the request whether you throw or return them, on both runtimes. `return redirect('/login')` in a loader and `return error(403)` in a guard now do what `throw` does.
  
  What changes in an app that returns them:
  
  - **Loaders** of pages and layouts: the visitor gets the redirect or the error page. The page no longer renders with the answer as its `data`. The types `LoaderData` and `ActionData` leave `Response` and `HttpError` out.
  - **Guards, `before` and `after` hooks, `handle` and plugins:** a returned `error()` refuses, as a returned `Response` does. Any other `Error` they return is a 500.
  - **Page actions:** a returned `error()` gives the error page with its status, not `form`. For something the form should show, return an object, such as `{ message: 'Taken' }`.
  - **Everything else that gives the framework a value** follows the same rule: endpoints, RPC and channel handlers, jobs, `ctx.defer`, `init`, `onStart`, schema transforms, body codecs, `head`, `defer()` and components. A job that returns an error has failed and runs again. A channel's `join` can refuse with a `Response` too.
  - **Audit:** `guard.denied` is written for every refusal of a guard, also for one it throws. In an app without an `audit` hook that is one more line of JSON in the log.
  
  **What to do:** if a loader gave the response of a `fetch` to its page, read it first (`return await res.json()`), because the request is now answered with it.
  
  On the Rust runtime:
  
  - Portable code may keep an answer in a variable, return it as one side of `a ? b : c` or from an arrow function, and return `error()` and `notFound()` from an endpoint. An answer that nothing throws or returns still stops the build. In a function of a store, throw it: one returned there stops the build now.
  - When a function of yours returns an answer, the functions that called it end with that answer, as before. New is that no `catch` on the way gets it. Throw it if a `catch` should.
  - An error in `head` answers the request. Before, the page rendered without that `head`.
  - `after` hooks also run on a redirect that a `before` hook returns, as on the TypeScript runtime.
  - A caught error reads as on the TypeScript runtime: the `name` of an `error()` is `Error`, not `HttpError`, and `JSON.stringify` gives its `status` only.
  - In your own crates, a `match` on `fyrqo::Value` needs an arm for the new `Value::Error`.
- 44ed5de: An `#[fyrqo::api]` endpoint now has the layouts of its folder in `src/routes`, as a `+server.ts` there has: their `guard`, `rules`, `before`, `after` and `docs`. Its folder is the deepest one whose URL its path begins with. The folder may be in a route group (`/dash/stats` in `(app)/dash`) and may name a parameter differently (`/orgs/[org_id]/members` in `orgs/[orgId]`). `fyrqo routes` and the MCP server's `routes` tool list the layouts of each endpoint.
  
  What changes in an app with Rust endpoints:
  
  - Run `fyrqo routes` and read which layouts cover each endpoint. The guards, rules (rate and body limits, cache, prerendering) and hooks of those layouts now apply to it.
  - A route has the parameter names of its folder. With `orgs/[orgId]`, the endpoint is `/orgs/[orgId]/members` in the typed client, the OpenAPI document, `routes.rs` and `ctx.route.id`. Change the calls that used the function's name. The function keeps its own argument.
  - Hooks in `src/hooks.ts`, plugins and Rust hooks see the folder's names too. Update what reads `ctx.params` or compares `ctx.route.id`: an access check for `/orgs/[org_id]/members` has to look for `/orgs/[orgId]/members` and read `ctx.params.orgId`.
  - The build stops when another folder matches the URL too and has a `guard` or a `before` hook that would not cover the endpoint. That is a folder in another group, or a `[[name]]` or `[...name]` folder, which cannot hold a Rust endpoint. When that layout has only `rules`, `after` or `docs`, the build warns and goes on. Both messages say what to write:
    - To choose a group, name it in the path: `#[fyrqo::api(GET, "/(app)/dash/stats")]`. The URL does not change.
    - For endpoints that need none of those layouts, add `src/routes/(api)/+layout.ts` with `export {}` and write `#[fyrqo::api(GET, "/(api)/api/items")]`.
  - A page and a Rust endpoint at one URL are one route, also when the page is in a group or names a parameter differently.
  - `/orgs/[org_id]/members/[id]` is not in the folder `orgs/[id]`, since its route would have two parameters called `id`. It is served as before. If a layout of that folder has a `guard` or a `before` hook, the build stops: give the last `[id]` and its argument another name.
  
  An endpoint that `backend.routes` leaves out neither stops the build nor warns. The attribute refuses a malformed path when the crate compiles.
- c692336: Give a Rust function the platform of its own request. In 0.22.0 and earlier, `ctx` in a Rust function could carry the address, client certificate and request id of a request that ran at the same time. This concerns `#[fyrqo::export]` and `#[fyrqo::api]` functions with a `ctx: &fyrqo::Ctx` parameter on the Rust runtime. Update, rebuild and deploy an app that has one. Its code can stay as it is, except in these cases:
  
  - A job, a schedule, `init`, `onStart`, your own cron and queue handlers on Cloudflare, and a page or endpoint cached for everyone (`revalidate`) have no visitor. `client_address()`, `country()`, `tls_peer()`, `request_id()` and `trace_id()` are `None` there. Send a job what it needs in its payload.
  - The same goes for a task or thread that a Rust function starts itself (`tokio::spawn`). Read these values before you start it, or hand the work to `ctx.platform.wait_until`, which keeps the platform of the request.
  - The handlers of a channel keep the platform of the request that opened the connection. On Cloudflare they run in the room's Durable Object, which knows no visitor: `fetch` and the bindings now always work there.
  - If you wrote your own host around the `fyrqo` crate: wrap the tasks that `Platform::wait_until` and `Platform::timer` spawn in `fyrqo::platform::inherit`, and implement `without_visitor` where you implement `as_any`. `fyrqo::platform::set_current` now sets the platform for code outside every request, without a visitor. A request no longer replaces it.
  - If your Rust code builds a `fyrqo::js::Promise` from a shared future: use `Promise::new` or `fyrqo::defer` instead. The type of its field changed.
  
  On Cloudflare, the work that `init`, `onStart` and your own cron and queue handlers hand to `ctx.platform.wait_until` now finishes. These handlers have the Worker's bindings also when no request came before them.
- 0c9d76e: On the Rust runtime, a value Fyrqo gives your code now reads as it does on the TypeScript runtime, or the build stops and names what is there. Some members used to read as `undefined`.
  
  - **A missing key is `null`.** `ctx.kv.get(key)` gave `undefined` on a Rust Worker: compare with `null`, as on every other host. On the Rust server, `ctx.files.get(key)` is also `null` for a folder, a path below a file and a name that is too long, where it threw.
  - **URLs.** `ctx.url`, `conn.url` in a channel and the `url` of pages, layouts, error pages and `head` all have `href`, `origin`, `protocol`, `host`, `hostname`, `port`, `pathname`, `search` and `searchParams.get(name)`. Keep one in a variable, destructure it or pass it on. As text it is the address, escaped as `new URL()` escapes it (`/ü` is `/%C3%BC`). Any other member stops the build. An island that gets `url` receives the address as text, as on the TypeScript runtime: pass `url.pathname` if that is what it reads.
  - **Hooks.** `onStart` and `onStop` get the app's stores next to `env`. `handleError` gets the context of the request or job that failed, its session and stores included. On Workers, `init` and `onStart` get the vars and secrets. On a server, `env` in `init`, `onStart` and `onStop` holds the variables of the process, on both runtimes: it was empty once the app was built. On Bun, Node and Deno, `ctx.platform.env.NAME` reads them too, as on the Rust server. The whole argument of `onStart`, `onStop` or `handleError` can't be handed to another function, which would miss the stores and the context: pass on what it needs, as in `report(error, ctx.requestId)`.
  - **Errors.** `String(e)`, `` `${e}` `` and `'…' + e` give the name and the message of an error in `catch`, `<ErrorBoundary>` and `handleError`; they gave `[object Object]`. `e.name` of a caught `error(404)` is `Error`, as on the TypeScript runtime: check `e.status`.
  - **More stops the build:** members the Rust runtime doesn't have on a caught error (`e.code`), `ctx.route`, `ctx.tls`, `ctx.job`, a hook's argument, and a D1 or R2 result; `cookies`, `session`, `request` and `requestId` in `head` (return what it needs from the loader and read it from `data`); `ctx.audit`, `ctx.defer`, `ctx.setHeader` and `ctx.signal` as values (use them where you need them); `ctx` as a condition in `handleError` (it is always there); `env[name]` in a hook (write `env.NAME`).
  - **More compiles:** `const { requestId, params } = ctx`, `fetch(url, { signal: ctx.signal })` in a job, and `head` and the hooks without a parameter.
  - **Cloudflare bindings.** A JSON var reads as its data. D1's `run()` gives `results`, and `meta` has all of D1's fields. R2's `head()` gives `version`, `httpMetadata` and `customMetadata` too, and `put()` gives the same instead of `undefined`. An option of `put()` that the Rust Worker does not pass on (`onlyIf`, `customMetadata`, KV's `metadata`) stops the build: call the binding from a `rust:` function. Options that come from a variable are checked when the code runs, and such an option is an error. An array or an object bound to a D1 statement is an error, not JSON text: bind `JSON.stringify(value)`. So is `undefined` bound through `ctx.platform.env`, as in D1 itself: bind `null`.
  - **On a TypeScript Worker,** `onStart` in `src/hooks.ts` or a plugin can use `kv`, `db` and `files` that are bindings. The first use failed, and every request got a 503.
  - **Interactive pages and error pages** come to life at load, as on the TypeScript runtime, not when they scroll into view.
  - **In Rust code,** `fyrqo::Value` has a new variant, `Url`, which `ctx.to_value().get("url")` and a page's `url` are: add an arm to a `match` that lists every variant. `Platform` has `env_var` and `env_value` (both with a default), and `RunningApp` has the named stores in `named`. `RawR2::put` gives what it stored, as `head` does, and `Jobs::with_reporting` takes the hook as a `JobFn` (`fyrqo::jobs::job_fn`).
- f263e17: `fyrqo dev` and `fyrqo build` warn when `src/hooks.ts`, or a file it imports, compares `url.pathname` in an app with
  locale prefixes or translated addresses. A page has several addresses there, and such a check sees only the one it
  names. Protect a section with a `guard` in its `+layout`, or compare `ctx.route.id` in a `before` hook.
  
  The guide's access samples now do the same. If you copied one from "Middleware", or from "Security schemes" in "OpenAPI
  & validation", compare your app with the new one: a section is protected by a guard, and an API answers only after it
  has verified a token or a key.
  
  The OpenAPI document and the API reference page are not routes: no guard and no `before` hook runs for them. To close
  them, compare `ctx.url.pathname` in `handle`. "The reference page" in "OpenAPI & validation" has the code, and the
  warning leaves such a check out.
- a3fdd0b: A `tsconfig.json` can extend a package by its name alone, as in TypeScript: `"extends": "@acme/tsconfig"` reads the package's `tsconfig.json`. Before, the build stopped with "Cannot find package".
- 92ed384: Answer all requests that wait for the same work on a Rust Worker. When several requests came at once, one of them did the work and the others got a 500. This happened while `init` or `onStart` ran, while a page or endpoint with `revalidate` had no copy yet, and when requests changed one session or raised one rate limit in Workers KV. Now the others wait and get their answer. `init`, `onStart` and a render for the cache run once, however long they take. Only if the request that runs one of them ends before it is done, another request begins it anew, after about three seconds.
  
  On the Rust runtime, a render for the cache now goes on when the route's `timeout` answers its request. The visitor gets the 504, and the next one gets the copy. Before, the render stopped there until another request came. If your code panics in such a render, the next request renders anew. Before, later requests for that page got a 500 as well.
  
  On a TypeScript Worker, such a render goes on too, for up to 30 seconds. Before, Cloudflare ended it together with the request that got the 504, and later requests for that page got a 500.
  
  On both runtimes, a request on Cloudflare now runs to its end when the visitor leaves, for up to 30 seconds. Before, Cloudflare could stop it in the middle: work that other requests waited for was lost, and what its code does last did not run.
  
  If you wrote your own host around the `fyrqo` crate and its requests can't share I/O, let `Platform::io_per_request` return `true`. If that host calls `App::init` or `App::start` itself, let it call `fyrqo::platform::set_current` before.

## 0.22.0

### Security

This release closes holes of earlier versions. Update soon when one of these describes your app.

- **Guards of a layout and endpoints.** A `guard`, `before` or `after` in a `+layout` now runs for the endpoints (`+server.ts`) below it. An endpoint in a guarded folder answered every visitor. ([GHSA-6w5p-8mwp-gjqw](https://github.com/fyrqo/fyrqo/security/advisories/GHSA-6w5p-8mwp-gjqw))
- **Pages cached for everyone.** A page with `revalidate` no longer sees anything of the visitor who caused the render: values a plugin derived from the request, stores of the session or the request. ([GHSA-883g-whp9-vjp5](https://github.com/fyrqo/fyrqo/security/advisories/GHSA-883g-whp9-vjp5))
- **`persisted()` and `resource()`.** Data passed as `initial` on the server stays with its own request. The first visitor's data was in the HTML of the visitors after them. ([GHSA-h379-4fcj-jcvv](https://github.com/fyrqo/fyrqo/security/advisories/GHSA-h379-4fcj-jcvv))
- **Realtime rooms.** A client that asks for a room when it connects joins it only when the channel's own code says so. ([GHSA-j7w2-76g7-pw3w](https://github.com/fyrqo/fyrqo/security/advisories/GHSA-j7w2-76g7-pw3w))
- **Imported guards on the Rust server.** A `guard`, `before`, `loader` or `action` that a route imports and exports again was left out of the build without a message. ([GHSA-6qvw-8pmr-2qmj](https://github.com/fyrqo/fyrqo/security/advisories/GHSA-6qvw-8pmr-2qmj))
- **Addresses behind a proxy.** With `trustProxy`, only the headers your proxy writes are read, `X-Forwarded-*` unless you set `server.forwardedHeaders`. A client could choose the address the app saw with a `Forwarded` header of its own. ([GHSA-f9mc-hg8p-3836](https://github.com/fyrqo/fyrqo/security/advisories/GHSA-f9mc-hg8p-3836))
- **`set()` on reactive objects** ignores a `__proto__` key in the data. ([GHSA-x4r7-hwfp-2w3j](https://github.com/fyrqo/fyrqo/security/advisories/GHSA-x4r7-hwfp-2w3j))

### Minor Changes

- 92fe56f: Keep browser hydration and both server renderers consistent for prop spreads, form values, boolean attributes, raw text and reactive imports. Type event targets per element, isolate render state, recover store writes, and bound navigation waits with `app.navigation.fetchTimeout`.
  
  Reject unsupported portable code before deployment. Harden native request cancellation, forwarded headers, transaction rollback, telemetry export, cookie handling, cache regeneration and ordered realtime delivery.
  
  Drain HTTP/3 requests under the server shutdown deadline. Isolate unwinding job handlers so later attempts and scheduled jobs still run.
  
  On TypeScript, set `portable: true` to keep Rust compatibility checks. Rust builds still require them. Local servers bind to loopback unless given `--host`. Trusted proxies use only `X-Forwarded-*` by default. Set `server.forwardedHeaders: 'forwarded'` for RFC 7239. Validate hook arrays and plugin options at build time. Authorize requested rooms and call `conn.join(room)` explicitly. Drain keyed jobs before migrating storage.
  
  Report initial dependency chains per route and allow shared module hints through `app.islands.sharedPreloadBytes`. Start route styles when navigating. Add optional atomic KV counters and identify replayed responses.
- 92fe56f: Keep compatible local signal values when editing an island in development. Resolve browser
  errors to source locations in the dev overlay using the generated scripts' inline source maps.
- 92fe56f: Choose unprefixed language entry points with `i18n.neutralPaths`, inspect the winning
  detector with `resolveLocale(...).matched` and optionally save country matches with
  `i18n.persistCountry`. Use `localeHandler` for an edge host or opt into a bundled
  Cloudflare Pages Worker and route list with `staticAdapter({ localeWorker: true })`.
- 92fe56f: Generate AsyncAPI 3 from selected realtime channel contracts. Rust servers can opt into a
  dedicated WebTransport listener or a WebRTC peer for data channels and encoded media. Both
  native engines are disabled by default.
- 92fe56f: Keep server-rendered children in islands, translate literal route segments with `i18n.translatePaths` and control prefetch memory with `navigation.prefetchMaxEntries` and `navigation.prefetchMaxBytes`. Add `css.fontFallbacks`, Cloudflare image transformations and opt-in Vercel ISR for public pages. Validate element module names and activation modes before generating browser imports. Update starter guidance for static slots and support Prismora 0.15 and 0.16 in themed starters.
- 92fe56f: Use `og.mode: 'files'` to validate prebuilt social images and fill missing tags without installing the renderer. Select public files per app with `publicAssets.include` and `publicAssets.exclude`, then inspect each decision in `loading.json` with `--report files`.
- 92fe56f: Publish Rust functions as typed JSON endpoints with `#[fyrqo::api(GET, "/items/[id]")]`. Fyrqo generates the route, request validation, OpenAPI contract and client types for the app's backend crate. The same endpoint runs through the development addon and the native compiler.
- 92fe56f: Add a local translation editor, dev-only pseudo-locale previews, opt-in background drafting with live updates, shared rolling quotas and CLI watch mode. Queue known catalog keys by demand in KV or SQLite, process them with leased workers and pull results for review. Support explicit dynamic translations and language directories for Markdown.
- 92fe56f: Compile Fyrqo JSX and TSX in Vite on Node with `fyrqo/vite`. Mount or hydrate a component with
  `fyrqo/vite/client` and render its HTML with `fyrqo/vite/server`. Vite stays an optional build tool.

### Patch Changes

- 92fe56f: Skip browser dictionaries for languages an island's pages do not publish. Preserve shared labels on other routes. Identify static registration overlap and report each route's element loader and dynamic dependencies in `--report files`. Ignore JSX comments and unrelated error boundaries.

## 0.21.0

### Minor Changes

- e267eb8: Enable HTTP/3 and HTTP/2 alongside HTTP/1.1 on native Bun TLS listeners with
  `server.tls.http3: true`. Allow UDP on the same port. Bun manages its own Alt-Svc lifetime.
- de7e653: Register custom elements per page with `elements`, generate JSX attributes from a local custom
  elements manifest and subscribe with `on:event-name`. Set `budgets.pageJs` or `budgets.routes`
  for reachable JavaScript, loading phases and CSS. These options are opt-in.
- de7e653: Drop excluded HTML boundaries and loading modules when the route list keeps only endpoints. Compile layout rules without their UI in endpoint-only Rust builds. The Rust renderer is now a default Cargo feature that generated endpoint builds can omit.
- 257b76e: Resolve named apps independently with nested overrides, configurable inheritance and per-service
  resource controls. Review overrides that previously replaced a whole nested object. Use
  `inherit: { server: false }` to start with fresh server options. See the services guide.

  Declare each named app's public variables explicitly. Review existing service plugins for
  same-name replacements. Opt into blue-green releases, the built-in TCP proxy and private
  application handoff with the deployment guide. Existing single-app builds need no operator.
- de7e653: Add opt-in WebTransport channels over host-accepted bidirectional streams in TypeScript and Rust, with ordered framing and bounded queues. WebRTC signalling now accepts native peers, orders early ICE candidates after remote SDP and supports cancellation and error handling. The default transports remain unchanged.
- de7e653: Derive opt-in unary gRPC and Connect endpoints, a typed Connect client, proto3 definitions and portable Rust descriptors from POST contracts. Both runtimes validate bounded Protobuf messages. Native HTTP/2 responses send gRPC status trailers.

## 0.20.3

### Patch Changes

- 4b1fa6d: Avoid repeatedly copying embedded fonts during CSS minification and preserve escaped separators.
  Command help now exits before loading app configuration or starting a build, server or generator.
  The installed MCP guide includes the release's measured bundle sizes and budgets.

## 0.20.2

### Patch Changes

- 0beb0a0: Use the tightest visible Linux cgroup v2 CPU quota for `server.reserve` on Bun, Node, Deno and Rust. Servers with less than one core now measure usage against the CPU time allocated to them. The quota check runs at startup.

## 0.20.1

### Patch Changes

- 62e6a6c: Keep links and language menus on published pages with `localesFor(path)`. Avoid advertising error pages and duplicate sharing locales, and flag conflicting page metadata.
  
  Use `i18n extract --route` and `--locale` to update a subset of a catalog without removing other translations. Assign shared content to pages and optionally protect tokens during review and builds. The detailed report describes the source map policy for JavaScript and generated catalogs.
- 36c521a: Release the renderer and image buffers after each link preview or SVG icon, including failed renders. This reduces peak memory during large static builds and preserves the generated PNGs.

## 0.20.0

### Minor Changes

- 38c98a5: Translate shared labels at render time, audit exactly what each route serves and review optional translation drafts before publication. Configure language, script, direction, detection, indexing and edge redirects per app. The loading report separates catalogs, scripts and source maps.
  
  Define named apps alongside shared settings in one config. Select a default, use the terminal picker or run a chosen set with bounded parallelism in dev, build and preview. New service starters keep translations with their UI and include the relevant project commands.

## 0.19.1

### Patch Changes

- d46402a: Client navigation can now capture the first island interaction while the browser is still downloading the router. Both renderers put the inline loader after the server HTML and store state and let it run independently of the router. Pages without islands still omit the loader.

## 0.19.0

### Minor Changes

- 080115a: Set `app.islands.lifecycle: true` for a typed `fyrqo:island-state` event and `data-fyrqo-state` snapshot as each island waits, loads, mounts or fails. The default loader omits reporting. Reconnecting an island discards stale work from its previous connection.

  Choose `css.split: 'layout'` to reuse layout styles across pages with different CSS. Both runtimes apply shared, layout and leaf sheets in order. This mode defaults to `css.shared: 1`. Existing boolean settings keep their behavior. The detailed build report lists the emitted stylesheets and the CSS budget includes every sheet on a route. Client navigation discards superseded styles and waits for links with the correct media and integrity attributes.

### Patch Changes

- db8aaea: Keep the older browser targets for `css.transpile` on Bun 1.5. Use a fallback declaration for properties such as `light-dark()` that the bundler can leave intact. Reduce repeated work in DOM bindings, route stylesheet loading and request authentication. Restore a saved preference without writing it back and handle a cleared preference record.
- dc69f0c: Keep endpoints such as `/api/v1/status` when a build includes `/api/*/status`. The route report, generated service types and both runtime builds now account for literal, optional and rest segments when applying wildcard filters. Selecting a specific URL on a dynamic page keeps HTML errors available on both servers. A trailing `/**` covers descendants even with `exact: true`. Single-segment wildcards now require a nonempty segment on both runtimes, including for the root path. The starter uses the same rule when it decides which examples to generate.
- 2b3115b: Keep browser entry points in a stable order when island source files finish loading at different times. This avoids needless changes to shared chunk names and the client navigation build ID.
- 080115a: The optional Prismora setup uses the 0.13 line for new dependencies and preserves existing pins. `fyrqo add prismora` recognizes a theme or foundation imported directly in app CSS or the root layout. It can remove the redundant default palette from unchanged starter CSS after theme generation. Local CSS imports after layer order declarations now bundle in order, including nested sheets and unquoted local URLs.

## 0.18.0

### Minor Changes

- e25f430: Reuse unchanged route modules on local edits and update only the affected pages when the import graph allows it. Check required API contracts at build time with `api.implements` or against a deployed service with `fyrqo api verify`. Compile operation validators for production JavaScript and Rust servers.
- e25f430: Configure sessions, idempotency, OpenAPI, the API reference, health checks, metrics, profiling, telemetry, access logs and request IDs from `fyrqo/plugins`. The names are reserved for built-ins. Rename any custom plugin and rule with a matching name. Old configuration keys work until 1.0, with migration help from `fyrqo doctor`. Generated servers leave out unused host features.
- e25f430: Select a Rust storage factory with `driver: { rust: 'local_store::driver' }` on KV, database, file and named stores. Pair it with the corresponding TypeScript driver in the hooks file for development. The build checks each pairing and keeps implementation-only imports out of the native app.
- e25f430: Use typed multipart file fields, ranged downloads, cursor pages and JSON event streams in endpoints. `createDataClient` adds these transfers and page iteration without loading that code in JSON-only clients. Empty files now reject suffix ranges consistently on both servers.
- e25f430: Choose a single app, a workspace or multiple services when creating a project. New projects default to pages and a typed API, install dependencies and initialize Git where needed. Use `--kind app` for pages alone or `--no-install --no-git` to handle setup yourself. Save answers in JSON or use a reviewed local or HTTPS template.
  
  Use `fyrqo sync --workspace` for shared contracts, `fyrqo add` for optional features and `fyrqo g` for files that follow your project's directories and schema library. Preview changes with `--dry-run`. Use `fyrqo add --npm` when a package shares a feature's name. Test one service with `loadApp(root, { service })`. The in-process test handler builds the local Rust addon for `rust:` imports. Keep build-only schema constants out of the Rust runtime and infer response bodies from third-party schemas.

### Patch Changes

- ec7f163: Generate client navigation directly at its hashed URL so linked and hidden router source maps remain intact. Discard stale island loads, failures and captured events after removal. Show Brotli CSS bytes for each route in `fyrqo build --report files` and `loading.json`.
- e25f430: Accept schemas from Zod and Valibot under strict optional property checking and retain their distinct input and output types.
- e25f430: Prevent concurrent retries inside one handler from both executing. Match the host, query, representation and declared credentials before replay. Event streams stay live and a 205 stays empty. A retry against an older stored fingerprint can return 422 until the record expires. Confirm the operation before using another key. Cursor pages now support the ETag plugin consistently on both runtimes.
- e25f430: Compare selectors within their CSS scopes when checking page-specific stylesheets. Two components can use the same local selector in different scopes without a false order warning.
- e25f430: Honor a custom static publish folder during preview and keep private server output separate. Hash the framework's layout and shared CSS under same-origin style policies and link per-route CSS so the policy stays short.

## 0.17.5

### Patch Changes

- 6f8664f: Retry occupied preview ports for Rust and multi-service builds, keep local previews independent of deployment ports, and handle the edge of the TCP port range. Honor client encoding weights, no-transform directives and disabled compression caches consistently on the TypeScript and Rust servers. Rebuild native previews to enable retries.

## 0.17.4

### Patch Changes

- bf627d7: Keep selected builds independent of unrelated service entry points and target runtime overrides. Generate per-service TypeScript projects for conflicting route IDs. Use the selected service for development, preview, worker jobs and Tauri setup. Include named Rust dependencies in diagnostics. If applications share paths, run fyrqo sync and check each generated service project instead of relying on whichever application was listed first.

## 0.17.3

### Patch Changes

- 360fe8c: Follow source and public directories created during development, validate loading options before building, and distinguish script preload hints from executable JavaScript in document reports.

## 0.17.2

### Patch Changes

- b05a10f: Count responsive image references in route reports and distinguish static reachability from startup cost. With `--report files`, inspect each generated document's loading strategies, shared chunks, dynamic import paths, conditional islands and CSS coverage in `loading.json`.

## 0.17.1

### Patch Changes

- 941e919: Refresh development folder watchers on configuration changes and release them on shutdown. Avoid a second rebuild for source modules written by type generators. Swap styles for edits to images and fonts used only by CSS. Preserve the original host when routing requests to a development service by prefix.

## 0.17.0

### Minor Changes

- 3dd5cf1: Run project type generators before sync and development builds. Reuse unchanged styles and the island loader during development and watch assets referenced from CSS. Show eager and total JavaScript separately in the route report, report compression progress and count the files in a static deployment.

## 0.16.1

### Patch Changes

- 557fab8: Show build progress and a per-route report with rendering modes, API methods, response bytes and counts of direct assets and reachable JavaScript files. Reuse the Brotli measurements of unchanged outputs across production builds. Use `--report summary` for compact output or `--report files` to include each JavaScript chunk.

## 0.16.0

### Minor Changes

- 8f0b6c3: Reuse unchanged JSX transforms across development builds, batch file notifications from one save, serve public assets in place and swap linked CSS without fetching the page again. Each service becomes available as it finishes starting. Builds without islands omit the loader from the server manifest. Development keeps eligible installed JavaScript dependencies loaded across edits. Route size reports break out lazy chunks and measure the router after its import paths change. Resolve island scripts by their exact source file and track browser inputs correctly when running from a different directory.
  
  Skip deployment files during live development and share unchanged browser bundles between server edits. Resolve the live page options and security headers together.
  
  Generate endpoints with selected methods, contracts and tests, islands, stores and channels with the CLI and local assistant tools. Preview all destination paths before writing.

## 0.15.1

### Patch Changes

- 52b6a98: Respect named services in project checks, route discovery, build sizes and route generation. In a project with services, choose the target with `fyrqo generate --service <name>` or the `service` argument to the size and create_route tools. Collect Rust and public environment declarations from service entries during sync.

## 0.15.0

### Minor Changes

- 6422cca: Use fyrqo check --json to inspect routes and islands. Connect fyrqo mcp to search the installed guide offline, inspect an app and generate route files.

### Patch Changes

- 6422cca: Keep named driver factories lazy so static pages do not open unrelated databases. Skip layout islands, client navigation and app CSS for endpoints-only builds without HTML boundaries.
- e91e1b5: Skip production compression during development, reuse the server module during discovery and update CSS independently. Keep the last working build on errors and retain the previous generation for outstanding requests. Explain secret scan matches in the terminal and hide the details in browser errors.
  
  Reuse unchanged client output on server edits and handle same-origin links inside open shadow roots with the client router.
- 6422cca: Render pages, endpoints and the static 404 at the correct URL with app.trailingSlash set to always. Respect the setting in static preview.
- 6422cca: Upgrade registered custom elements before binding their properties. Components mounted inside Show now receive synchronous updates without reverting to stale values.

## 0.14.1

### Patch Changes

- c0d7bcb: Keep dev rebuilds from retaining old server modules and failed build folders. Edits arriving during a rebuild now run together after it finishes.
- fc0bb70: Keep the template's strict security headers when generating a config with `bun create fyrqo` or `fyrqo init`. Existing configs stay unchanged. Apps generated with 0.14.0 or create-fyrqo 0.9.0 should check their plugins against the security guide.

## 0.14.0

### Minor Changes

- c0f2393: Initialize a directory with `fyrqo init` and create route files with `fyrqo generate`. Preview either command with `--dry-run`. Choose a starter with `--kind` and select any supported TypeScript deployment adapter. The scaffolder now rejects missing option values, unknown flags and ambiguous arguments.

## 0.13.0

### Minor Changes

- fdfde18: Fyrqo's built-in HTTP features are plugins now (RFC 0031 §1), from the new `fyrqo/plugins`: `cors()`, `rateLimit()`,
  `cache()` (the response cache's store and CDN purge by tag), `compression()`, `etag()` and `securityHeaders()`
  (everything `security` holds, `preset: 'strict'`, CSP nonces, SRI, Trusted Types and change reports included). Each
  takes the options of the config key it replaces and answers as it did, at the same place in the request, on both
  runtimes. Nothing is on unless listed. A build that doesn't list one has none of its code: the server entry passes
  the handler only the built-ins in use, and the Rust binary is built with only their Cargo features (`cors`,
  `rate-limit`, `cache`, `etag`, `security-headers` of the `fyrqo` crate, `compression` of `fyrqo-server`). An app's
  plain server bundle is about 13 kB smaller (minified).
  
  The old keys (`backend.cors`, `app.rateLimit`, `app.cache`, `app.cdn`, `server.compression`, `app.etag`, `security`)
  keep working until 1.0. Each warns once per start with the line to write, and `fyrqo doctor` lists them. With both,
  the plugin wins. `definePlugin()` refuses the built-ins' names. An app's own Rust crate should depend on `fyrqo` with
  `default-features = false` (new crates do), so that the build decides which built-ins are in the binary. The starter
  lists `securityHeaders({ preset: 'strict' })` in place of `security`.
- fdfde18: Services (RFC 0031 §3): `services` in `fyrqo.config.ts` splits one repository into services, each with its own start
  file (`defineService()` from `fyrqo/server`: its routes, hooks, plugins and any option of an app), port, host, TLS,
  runtime, route lists and environment. `fyrqo dev` serves them all, on one port with a prefix or host each, or on a
  port each (`dev.servicePorts`), and one that fails to build leaves the others serving. `fyrqo build` writes each into
  `dist/<name>/`, deployable alone (`fyrqo build billing` builds one), `fyrqo start billing` runs one, on the TS server
  or its Rust binary, and `start()` from the new `fyrqo/serve` does it from code. `fyrqo sync` writes `Services`, so
  `createClient<Services['billing']>()` is typed from the service's schemas. An isolation check (`isolation: 'warn'` by
  default, `'error'`, `'off'`) names the import chain when a service imports another's runtime code. Each service has
  its own OpenAPI document and reference page, with a switcher to the others'. Without `services`, nothing changes.

## 0.12.0

### Minor Changes

- edd7c42: Nine bounds and intervals that were fixed are now options, with the same defaults, on both runtimes: `server.telemetry.batch` (512) and `server.telemetry.queue` (2048), `security.reportMaxEntries` (1000), `app.deferMaxTasks` (1024), `server.reserveInterval` (1000 ms), `server.retryAfter` (1 s), `server.profile.cpuMaxSeconds` (60), `server.restartDelay` (1000 ms, TypeScript workers) and `server.tls.altSvcMaxAge` (86 400 s, Rust's HTTP/3). A value that is not a whole number from its least value is a config error naming the option.
- 9193138: Each page can load only its own CSS (RFC 0009), opt-in with `css: { split: true }`. The build writes a shared stylesheet (`src/app.css`, the root layout's CSS, the error, not-found and loading pages' CSS, and files more than `css.shared` of the routes use, half by default) and one per route with the rest of the CSS its layouts, page and components import. A page links the shared sheet, then its own; small sheets are inlined, each on its own. Both runtimes write the same links. The client router loads the next page's new stylesheet before it swaps (at most `navigation.cssTimeout`, 3 seconds by default) and prefetching fetches it ahead. The build warns when two files that style the same selector reach a page in another order than one stylesheet had them (`css.warnConflicts: false` turns it off). Off by default: one stylesheet, as before, and the client router without the code for it (its size unchanged).

### Patch Changes

- 9193138: CSS rules come in import order, the same on every build: `src/app.css`, then the root layout, then each route by id (its layouts, then its page), each module's imports in the order they are written. Before, the order followed the bundler's parallel load order and could change between builds.
- 9193138: `css.transpile: true` sends the stylesheets through Bun's bundler again, which lowers them for Chrome 80 and Safari 14 as before 0.11.3; by default CSS is still served as written. `css.minify: false` keeps comments and whitespace in production stylesheets.
- 9193138: `fyrqo preview` of a static build no longer compresses when the app sets `server.compression: false`. Unset, it still compresses as a static host does; settings you give are used as given.

## 0.11.3

### Patch Changes

- 803a43e: The stylesheet is bundled and minified as written. Bun's bundler rewrote modern CSS for Chrome 80 and Safari 14 (`light-dark()` into variable toggles, `:is()` into `-webkit-any()` and `-moz-any()` copies, nesting flattened), and it has no setting to stop. That grew a stylesheet by more than a third: www.fyrqo.com's went from 321 KB to 441 KB (33.70 to 35.99 KB with brotli). Fyrqo now inlines `@import`s itself, keeping their layer, supports and media conditions, and reads `url()` assets as before. Every browser Fyrqo supports (Baseline Widely available) reads the CSS as written.
- 803a43e: `fyrqo preview` of a static build compresses its files, as every static host does, using `server.compression`'s settings when you give some. It said it did, but `server.compression` is off by default (it's the setting of `fyrqo serve`), so a local Lighthouse run measured every file uncompressed.

## 0.11.2

### Patch Changes

- 4a452be: Client navigation keeps a layout's scroll positions when it starts a custom element again. When the server sends
  other markup for a defined custom element (a nav filter whose current link changed), the router puts a new one in its
  place; until that one drew, the box around it had nothing to scroll, so a sidebar went back to its top on every
  page. The boxes it sits in now keep where they were.

## 0.11.1

### Patch Changes

- 79c7358: The client router watches the page's size only while it still owes a scroll position (back to a place the page was not yet tall enough for), not for the page's whole life. An app whose own `ResizeObserver` changes a height no longer gets a "ResizeObserver loop completed with undelivered notifications" error in Safari and Chrome because of the router.

## 0.11.0

### Minor Changes

- 6211123: Nothing assumes an API lives under `/api` (RFC 0019). Links no longer localize a hardcoded `/api`: the build finds
  the folders whose routes are all endpoints (`/api`, `/v1`, wherever they are) and both runtimes leave links to those
  alone, with `i18n.unlocalized` for more. `api.base` serves every endpoint under a prefix without moving its folder
  (`/v1`), while a page in the same folder stays at the folder's URL; the OpenAPI document, the typed client and both
  runtimes follow it.
- 0aa4c9a: The API reference page (`api.docs`) is rebuilt as Fyrqo's own (RFC 0031 §7). Operations sit in groups that nest to
  any depth: by route folder, by tag (`api.docs.groups: 'tags'`), or named with `route({ group })` or a `docs` export in
  a route file or a layout, which covers everything below it (`group`, `order`, `description`, `hidden`, `status`). A
  lifecycle per operation and group (`status: 'live' | 'beta' | 'experimental' | 'retired'`, a `successor`, and
  `route({ deprecated, sunset })`'s dates) shows as badges, banners with the deprecated-since and sunset dates and the
  time left, and a status filter. Path versions get a switcher and a changelog between versions with breaking changes
  marked; with `api.version`, each versioned operation shows the header that reaches it. "Try it" builds the request
  from the schema, picks the environment from `servers`, takes a credential per `api.security` scheme once (kept in
  `sessionStorage`, sent only with the operations that name it) and shows the real response. Code samples (curl,
  `fetch`, `createClient`), rate limits and `Cache-Control` from route rules, webhooks, a schemas section, permalinks,
  search, light and dark mode, and `api.docs.clients` for other services' documents with a service switcher. The
  document carries it all as `x-fyrqo-*` fields. Server-rendered, with about 3.9 kB of script (gzip); the page follows
  `app.trailingSlash`. `api.docs.groups` now defaults to `'folders'`.
- fe5da81: `before` and `after` hooks around routes: in `src/hooks.ts`, a layout, a page or endpoint, or one method's `route()`.
  A `before` adds `locals`, answers, or throws; an `after` changes or replaces the response. `background(hook)` and
  `ctx.defer(task)` run work after the response, bounded and reported to `handleError`. Both runtimes. See
  [Middleware](https://www.fyrqo.com/docs/middleware#before-and-after-hooks).
- 67b33c6: Before the first paint (RFC 0014): `app.beforePaint` modules (`export default beforePaint(…)` with helpers from the new `fyrqo/before-paint`) become minified inline scripts in every page's `<head>` on both runtimes, checked for size, `import()` and secrets; `persist.reflect` mirrors a store's fields onto `<html>` from the saved copy with no code; `persist.source` (`'storage'`, `'server'` or a function) says whether the server's snapshot or the saved copy wins; `bootValue(name)` reads what a before-paint script handed over.
- dfff199: Body codecs (RFC 0031 §6): `export const codecs = [{ type, decode, encode }]` in `src/hooks.ts` adds body types to
  the built-in JSON, form data, `text/*` and bytes. A request body of a codec's type is decoded before `route()`
  validates it (a decode error is a 400 that says why), and an endpoint that returns data instead of a `Response` is
  answered in the type `Accept` asks for (q values and `*/*`, JSON first; a 406 when none fits). With codecs, a body of
  a type no one reads is a 415 where the route declares a body. `codecConformance` in `fyrqo/test/drivers` checks a
  codec. On the Rust server, a `#[fyrqo::codec("type")]` type implementing `fyrqo::codec::Codec` is the codec's Rust
  half, registered by `fyrqo build` (or `AppBuilder::codec`); a TS codec without one runs on the TS runtime only and
  the build warns. Apps without `codecs` are unchanged.
  
  With the other server features, on both runtimes: decoding comes after the 308, 429, 401, CSRF 403 and 413, so a
  caller with no credential gets the 401 whatever its body; `bodyLimit` counts the bytes received and no codec reads
  past it; plugins run before the decode and their `after` sees the encoded answer; with `app.etag` the tag is over the
  encoded body; an endpoint picked by `Api-Version` uses the codecs; the OpenAPI document and the reference page list
  the codecs' types beside JSON (`openapiDocument` takes them as a fourth argument).
  
  The response cache keeps one copy of a cached endpoint per type `Accept` picks (each with `Vary: Accept`), so a
  client never gets a copy in a type it did not ask for; apps without codecs keep their keys. On the Rust runtime a
  `route()`'s own `after` hooks see the encoded answer, as on TS.
- 7f242f5: Contract first (RFC 0019 §2): `contract({ method, path, …schemas })` declares an endpoint in a module islands, tests and
  other services can import, and `implement(contract, handler)` serves it with validated, typed input, on both runtimes. A
  response that is not the contract's body is a type error, and a contract whose method or path is not its route's fails
  the build. The typed client calls a contract with `api.call(getUser, { params })`. `fyrqo/client` exports `Params`,
  `Query`, `Body`, `ResponseOf`, `ErrorOf` and `RequestOf`, which take a route id, an OpenAPI path, a contract or a
  `route()` handler; `LoaderData` and `ActionData` also take a route id. The generated API types carry every declared
  response by status.
- 777a480: `ctx.cookies` and `ctx.session` (RFC 0018). Cookies are read decoded and set with secure defaults (`Secure`, `HttpOnly`, `SameSite=Lax`, `Path=/`), and a cookie browsers would drop throws. `app.session` keeps a visitor's session in an encrypted, signed cookie (AES-256-GCM, key from `SESSION_SECRET` through HKDF, the cookie name bound in), with absolute and idle timeouts, key rotation, `regenerate()` after sign-in, `destroy()`, and `authAge()` for step-up checks. The Rust runtime reads and writes the same cookie, and TypeScript loaders that use either compile to it.
  
  `export const guard` in a page, layout or endpoint protects it (RFC 0018): layout guards run first, outermost first, then the route's own, all before any loader, action or handler. `false` answers 403, a thrown `redirect()` or `error()` answers with it. The export never reaches the browser, and the Rust runtime runs the same guards. `ctx.locals` is typed through the new `Locals` interface.
  
  `security.cspNonce`: a fresh nonce per rendered page in the policy's `script-src`, on every script Fyrqo writes and the scripts of `app.head`, and in `ctx.nonce` for the app's own. Page markup never gets it. Both runtimes.
  
  Rate limits: `app.rateLimit` by path, and `export const rateLimit = { limit, window, key }` in a page or endpoint. Fixed windows counted in `ctx.kv` per client address, session or everyone; past the limit, a 429 with `Retry-After`, and the IETF `RateLimit-Policy` and `RateLimit` fields on every limited answer. Both runtimes.
  
  Idempotency keys: `export const idempotent = { ttl }` in an endpoint or a page with an action. A repeated `Idempotency-Key` gets the first answer (kept in `ctx.kv`, per route and visitor); 409 while the first runs, 422 for the same key with another body. Forms enhanced by client navigation send a key per submission and ignore a second click while the first is on its way. Both runtimes.
  
  `handleError` in `src/hooks.ts` hears of every unexpected server error (loaders, actions, endpoints, rendering, streamed regions, regeneration, failing error pages) with the request, the status and where it happened, to report it; it can't change the answer. `ctx.requestId` names each request (the host's id, `X-Request-Id`, the `traceparent` trace id, or a new one), and error pages get it as `requestId`. Both runtimes.
  
  `sourcemap: 'hidden'` writes the browser build's source maps to `dist/sourcemaps/`, never served or linked, for an error reporter; `true` links them next to the files.
  
  `ctx.audit(event, details)` writes audit events, `{ event, at, requestId, ip, user, details }`, to `audit` in `src/hooks.ts` or as JSON lines on stdout. Fyrqo records `session.regenerated`, `session.destroyed`, `guard.denied`, `csrf.refused` and `rate.limited` itself. Both runtimes.
  
  Access logs redact the values of query parameters that carry secrets (`token`, `code`, `password`, `key`, `signature`…; `server.logs.redact` adds more) and say which server wrote them (`runtime`). The Rust server's log `time` is now ISO 8601, as the TS server's is.
  
  `security.sri` turns on Subresource Integrity: SHA-384 `integrity` on the stylesheet, island preloads and router script, and an import map with every module's hash so `import()` is checked too. Both runtimes.
  
  Trusted Types: Fyrqo's HTML sinks (compiled templates, pages the client router fetched, locale swaps) go through a `fyrqo` policy, so `require-trusted-types-for 'script'` with `trusted-types fyrqo` works.
  
  `security.preset: 'strict'` gives every `security` option not set its strictest value: the CSP with Trusted Types and `base-uri 'none'`, `frameOptions: 'DENY'`, COOP and CORP `same-origin`, `permissionsPolicy`, HSTS with preload, and `sri`. `security.crossOriginResourcePolicy` is new.
  
  `app.session.store: 'kv'` keeps session data in `ctx.kv` (`fyrqo:session:<id>`) with only the encrypted id in the cookie: sessions can hold more and be ended on the server by deleting their key. Both runtimes.
  
  `signal(value, { equals })` and `computed(fn, { equals })`: `false` tells on every write, or pass a comparison; `shallow` and `deep` come from `fyrqo/store`.
  
  `fyrqo doctor` checks a project's setup (Bun, old packages, installed version, unknown options, the Rust crate's release, generated types, `.env` files git would commit) and says how to fix each problem; `fyrqo info` prints versions, OS, adapter, backend and features for a bug report, without secrets.
- d260dd5: CPU profiles in `server.profile` (RFC 0029): `GET /_fyrqo/profile?cpu=<seconds>` (5 by default, at most 60) samples
  the server and downloads the profile. Bun and Node answer a `.cpuprofile` (Chrome DevTools' format) from their
  inspector, Deno where its `node:inspector` has a session, and `fyrqo dev` too. On Rust, `profile: { cpu: true }`
  builds the binary with pprof's sampling profiler (the new `cpu-profile` feature of `fyrqo-server`) and the endpoint
  answers a gzipped pprof profile. Outside `dev` only with `FYRQO_PROFILE_TOKEN`; one profile at a time (409). See
  [Deployment](https://www.fyrqo.com/docs/deployment#cpu-profiles).
- caabc84: Data drivers of your own (RFC 0023). Export `drivers` from `src/hooks.ts` (`satisfies Drivers`, from `fyrqo/server`):
  each takes the place of the `data` option of the same name, as an object or a function called once with the host's
  `env`, in `fyrqo dev`, the built server and every JS adapter. `ctx.db` gets the driver's own type, extra methods
  included, from `.fyrqo/types/data.d.ts`. `data.kvs` and `data.dbs` (and `drivers.kvs` / `drivers.dbs`) add named
  stores: `ctx.kvs.cache`, `ctx.dbs.analytics`, on both runtimes. `Database` gains optional `transaction(fn)`, `batch`
  and `dialect`: SQLite has all three, D1 `batch` and `dialect`, on both runtimes (`transaction` compiles to Rust
  later). `fyrqo/test/drivers` exports the conformance checks the built-in drivers pass (`kvConformance`,
  `databaseConformance`, `fileStoreConformance`), and Rust has the same checks in `fyrqo::data::conformance`. A
  driver object in `fyrqo.config.ts` is refused with where it goes. Fyrqo ships the interfaces and its built-in drivers,
  not drivers for other products.
- 295fc63: Nothing that changes a response turns on unless the app sets it (RFC 0031 §2). Compression, `ETag`s, and the
  `X-Content-Type-Options` and `Referrer-Policy` headers are now off by default, on both runtimes. Cross-site form posts
  are still refused by default, and the new `app.csrf: false` turns that check off, on both runtimes.
  
  What changes for you, with the one line that brings each old behaviour back:
  
  - **Compression** is off in `fyrqo/serve` and the Rust server: `server: { compression: true }` (or its settings, as
    before).
  - **`ETag` and 304 on pages and `json()` answers** are off: `app: { etag: true }`. `If-None-Match` is not answered
    without it.
  - **`ETag` and 304 on static files** are off: `server: { static: { etag: true } }`. `Last-Modified` is unchanged.
  - **`X-Content-Type-Options: nosniff`** is not sent: `security: { contentTypeOptions: 'nosniff' }`.
  - **`Referrer-Policy: strict-origin-when-cross-origin`** is not sent:
    `security: { referrerPolicy: 'strict-origin-when-cross-origin' }`.
  - `security: { preset: 'strict' }` still sends both headers, so apps that use the preset get the same headers as before.
  
  New: `app.csrf` (default `true`). `app: { csrf: false }` lets form posts from any site reach pages with an `action` and
  endpoints. `app.trustedOrigins` still lets in only the sites it lists. Realtime channels still refuse cross-site
  connections.
  
  New: `app.trailingSlash` (`'never'`, `'always'` or `'ignore'`), on both runtimes. The default, `'never'`, is the 308
  from `/about/` to `/about` that every app had, so nothing changes. `'always'` sends `/about` to `/about/`; `'ignore'`
  serves both and gives each page a canonical link to the URL without the slash. Prerendered pages on `fyrqo/serve` and
  the Rust server follow it, Cloudflare's `assets.html_handling` follows `'never'` and `'always'`, and the Vercel build adds a CDN
  redirect for `'always'`.
  
  Changed: on endpoints, a cross-site form post is now refused before guards and `before` hooks run, not after, so no
  app code runs and no body is read for it. The order before guards is: trailing-slash redirect (308), rate limit
  (429), missing credential (401), cross-site form post (403), body limit (413). Page actions keep their check right
  before the action.
- 3de0fef: Hooks, the rest of RFC 0019 §6, on both runtimes:
  
  - **Typed `locals`.** What a `before` hook returns in `{ locals }` is typed for what runs after it, with no cast:
    `src/hooks.ts`'s on every context, a layout's on the routes below it, a route's on that route
    (`RequestContext<'/x'>`), a method's (`route({ before })`) on its handler. `fyrqo sync` writes it into
    `.fyrqo/types/routes.d.ts` (the new `HooksFile`, and every route's layouts). `RouteLocals<'/x'>` and
    `HookLocals<typeof hook>` name them; `sequence(a, b)` keeps them.
  - **`ctx.route.id`**: the matched route's id (`'/blog/[slug]'`) in every hook, guard, loader, action and endpoint,
    the same on both runtimes; `null` where no route matched; a channel's path on a channel connection. Hooks get
    `HookRequestContext`, whose `route.id` is always set. `createContext({ route })` sets it in tests.
  - **Hooks on channel connections**: opening a channel connection runs `src/hooks.ts`'s `before`, then the
    `before` a channel module exports. One can refuse the connection or add to `conn.locals`.
  - **`#[fyrqo::before]` and `#[fyrqo::after]`**: hooks written in a Rust crate, named in any list from TS
    (`import { tenant } from 'rust:server'`). The Rust runtime calls them directly, the TS runtime through the addon
    or Wasm build, with the context as JSON.
  - `fyrqo/server` exports `background`, `sequence`, `Before`, `After` and `BeforeResult`, as the docs said.
- 5a9ac46: Background jobs and schedules (RFC 0023). A file in `src/jobs/` default-exports `job({ payload, retry, timeout,
  concurrency, schedule, timezone, run })` from the new `fyrqo/jobs`; `ctx.jobs.send(name, payload, { delay, key })`
  queues a run, typed by the job's name and checked by its schema. Failing runs are retried with backoff, the last
  failure becomes a dead letter (`ctx.jobs.failed()`, `ctx.jobs.retry(id)`) and reaches `handleError` with
  `where: 'job'`. Queues are an interface (`JobQueue`): built in are `memory`, `database` (a table in `ctx.db`, shared by
  every instance) and `cloudflare-queues` (the Worker's own queue). Cron schedules in any time zone run once across
  instances. A built server runs them (`--jobs on|off|only`, `FYRQO_JOBS`, `server.jobs`), Cloudflare Workers get cron
  triggers and a queue consumer, Vercel crons and Netlify scheduled functions are written, and `fyrqo jobs` lists the
  jobs, their next runs and the dead letters. Both runtimes. See [Jobs and schedules](https://www.fyrqo.com/docs/jobs).
  
  `HandleError`'s input is a union now: with `where: 'job'`, `ctx` is the job's context (no `url`) and `job` names the
  run. A `handleError` that reads `ctx.url` checks `where` first.
- 79b7c49: Listening and TLS, on both runtimes (RFC 0031 §4). All of it is off unless set.
  
  - `server.tls: true` (or `tls` without `cert` and `key`) makes a self-signed ECDSA P-256 certificate for `localhost`,
    `127.0.0.1`, `::1` and the listen hosts, keeps it in `.fyrqo/tls/` (the key readable by its owner only), and makes a
    new one when it expires (`tls.selfSignedDays`, 90) or the names change. Outside `dev` and `preview` the server says
    clients won't trust it. `cert` and `key` also take the PEM text.
  - Mutual TLS: `tls: { clientCa, clientCert: 'require' | 'request' }`. The verified certificate is `ctx.tls.peer`
    (`{ subject, sans, fingerprint256, notAfter }`). Bun serves it with `node:http2`; Deno's host can't
    (`require` stops the start, `request` warns).
  - `server.listen: ['0.0.0.0:3000', '[::]:3000', 'unix:/run/app.sock']`: several addresses, IPv6 and Unix sockets.
    `--port`/`--host` win over it, and it wins over `server.port`/`server.host`.
  - `server.admin: { port }`: health, readiness, metrics and profile served on that port only.
  - `server.proxyProtocol: true`: PROXY protocol v1 and v2 headers name the client; a connection without one is refused.
  
  **TLS is off unless set**: no `server.tls` and no `FYRQO_TLS_CERT`/`FYRQO_TLS_KEY` means plain HTTP and `ws://`, and
  a Rust build without `server.tls` leaves the TLS code out. `server.tls: false` now wins over the two variables on both
  runtimes (before, setting both turned TLS on anyway); the server warns once that it ignores them. With `tls` unset,
  setting both still turns TLS on.
  
  **HTTP/3 is now opt-in** on the Rust server (`server.tls.http3` defaults to `false`). To keep it:
  `tls: { cert, key, http3: true }`.
- 0f26d38: `server.metrics` serves Prometheus metrics (requests by method and status, a duration histogram, requests in flight and ISR states) at `/_fyrqo/metrics`, behind a bearer token when `FYRQO_METRICS_TOKEN` is set. `server.health` adds a readiness check at `/_fyrqo/ready`: 503 until `init` from `src/hooks.ts` has finished. `init` runs once before the first request is answered; one that throws keeps the instance out of rotation. Both runtimes.
- f6ad7ce: Nested state from `fyrqo/store` (RFC 0016): `draft` for copy-on-write updates (`user.update(draft((d) => { d.address.city = 'Paris' }))`), `setIn` with type-checked paths, `merge` (deep, with `replace`, `concat` or `byKey` arrays), `upsert`, `remove` and `move`; `reactive` objects with a signal per property (arrays, `Map` and `Set` included) and `set` to write a value in property by property; `linked`, a writable value that starts again when its source changes. A store field can be a `reactive` object.
- affdf29: Where a request spends its time (RFC 0029), on both runtimes. Responses carry a W3C `Server-Timing` header with
  their phases (`hooks`, `guard`, `load;desc="<route>"`, `render`, `handler`, `total`): in `fyrqo dev` always, in
  production with `server.profile` on and only for requests that send the `FYRQO_PROFILE_TOKEN` bearer token. The new
  `server.profile.slow` logs each request slower than that many milliseconds as one JSON line with its id, method,
  path (query redacted), route, status, total and phases. Metrics, spans and access logs now name the route that
  answered: `fyrqo_requests_total{method,route,status}` (`route=""` when none matched), `http.route` on spans and on
  the OTLP request metric, spans named `GET /blog/[slug]`, and `route` in access logs. Scrapers that match
  `fyrqo_requests_total` by its full label set must add `route`. See
  [Deployment](https://www.fyrqo.com/docs/deployment#server-timing-and-slow-requests).
- 6c9df0e: Clients from OpenAPI documents (RFC 0019). `clients: { billing: { openapi } }` in the config takes a URL, a file
  (JSON or YAML) or a package; `fyrqo sync` writes `.fyrqo/types/clients/<name>.d.ts`, so
  `createClient<Clients['billing']>()` is typed with paths, params, query, bodies, responses and the problem of each
  declared error status, from any OpenAPI 3.0, 3.1 or 3.2 document. `ClientSchemas['billing']` holds its named schemas.
  Only `fyrqo sync` fetches a URL: it keeps a copy in `clients/<name>.json`, which builds read, so they stay offline.
  `fyrqo api diff <old> <new>` lists each change between two documents as breaking or not (`--fail-on breaking` for
  CI, `--json`). The app's own `ApiPaths` now also reads `allOf`, `oneOf`, 3.0's `nullable`, tuples and `$ref`s to
  parameters, request bodies and responses. See
  [Other services' APIs](https://www.fyrqo.com/docs/openapi#other-services-apis).
- 7d7a162: The Dockerfile `rustAdapter()` writes runs the binary as a non-root user, `65532:65532` (distroless's `nonroot`, as
  numbers so Kubernetes' `runAsNonRoot` can check it); `rustAdapter({ docker: { user } })` sets another (RFC 0018).
  New guides: Containers & Kubernetes (Dockerfiles for Bun, Node and Rust, probes, graceful shutdown timing, a tested
  manifest, what several replicas share), Air-gapped installs, and the support policy, with `SECURITY.md`'s response
  targets: acknowledgement in 2 business days, a fix or mitigation for critical issues in 7 days.
- 23477c3: `fetch` in loaders, actions, endpoints and hooks works on both runtimes (RFC 0025), as the Fetch standard describes
  it for servers: redirects followed, no cookie jar, no CORS, a body read once, `signal` ends the call. The Rust build
  accepts `await fetch(url, { method, headers, body, signal })` with `ok`, `status`, `statusText`, `headers.get()`,
  `await res.text()` and `await res.json()`, and `await Promise.all([...])` over awaited calls runs them at once; any
  other form stops the build and says what to write. `server.fetch` bounds every call the same way on both runtimes
  (`timeoutMs` 10 s, `responseBytes` 5 MB, `redirects` 5, `connectionsPerHost` 64, an optional `allow` list of
  hosts), with the same errors. The Rust server has one pooled client per process (keep-alive per origin, HTTP/2 by
  ALPN, rustls with Mozilla's roots), put in the binary only when the app calls `fetch`; Workers send through
  Cloudflare's own `fetch`.
- 12c0f8a: Plugins (RFC 0031): `definePlugin()` from `fyrqo/server`, listed in `plugins` in `fyrqo.config.ts`. A plugin can
  add `before` and `after` hooks, typed values on `ctx` (`derive`), a key in `rules` with a schema, routes, `onStart`
  and `onStop`, build files and a config check. A plugin's key is a route rule like the built-in ones: set in the
  config by path, per layout, page or endpoint, and per method, with the same precedence, and `null` turns it off;
  `fyrqo routes` shows it. `derive` and `before` run in the list's order and `after` in reverse, around `src/hooks.ts`,
  layouts, routes and methods; they enter after the 308, 429, 401, cross-site 403 and 413 refusals, just before the
  guards, so a refused request runs no plugin code. The build bundles the config's plugin code into the server (the
  config itself stays JSON), so `fyrqo dev`, `fyrqo preview` and every adapter run the same plugin values.
  `fyrqo sync` writes `.fyrqo/types/plugins.d.ts`, so `ctx` has each installed plugin's values and `Rules` its keys
  (`BuiltinRules` is the built-in keys alone). `onStart` and `onStop` also come to `src/hooks.ts`: on `fyrqo/serve` and
  the Rust server `onStart` runs once every listener (and the admin port) is open, with requests waiting and readiness
  `starting` meanwhile, and a throw closes the listeners and stops the start; `onStop` runs after the drain, before
  the remaining connections close, within `server.shutdown.timeout`. Workers and functions start on the first request.
  A page's `action` can now carry its own `route({ rules })`, the built-in keys included, over the page's. On the Rust
  runtime a plugin runs through its Rust half, a `fyrqo::Plugin` made by a `#[fyrqo::plugin]` function; a plugin
  without one gets a warning. `fyrqo/test` adds `pluginConformance`. An app without plugins runs none of this.
- c92b27a: `reconcile(old, next)` from `fyrqo/store` gives back `next` with every part equal to the old value kept as the old object, so equal data updates nothing and one changed item re-renders only its row (array items matched by `id`, or `key`, else by position). Stores apply it to the server's snapshot, the saved copy and other tabs' changes, and `resource()` to its results; `reconcile: false` turns it off, `reconcile: { key }` changes the field.
- ee06bb7: Render options: pages and `GET` endpoints take `prerender`, `revalidate` and `cache`, each a plain value or an
  object, on both runtimes. `prerender` is `true` or `{ entries: () => [...] }`. `revalidate` is seconds or
  `{ after, every, stale, tags }`: `every` refreshes a copy on a timer on `fyrqo/serve` and `fyrqo-server` (serverless
  hosts get a build warning naming the route), `stale: false` never serves a stale copy, and `tags` are what the new
  `revalidateTag()` drops. `cache` is a string, `false` (`no-store`) or `{ public, private, noStore, noCache,
  mustRevalidate, immutable, maxAge, sMaxAge, staleWhileRevalidate }`, and wins over the header `revalidate` derives.
  A `GET` endpoint's answer is cached like a page's, apart from a page at the same URL. A route with both `prerender`
  and `revalidate` starts its cache with the copy the build rendered, then refreshes it on its schedule. A response
  that sets a cookie or says `private`/`no-store` is never stored. See
  [Rendering modes](https://www.fyrqo.com/docs/rendering#cached-and-refreshed-revalidate).
  
  **Upgrading:**
  
  - `export const entries = () => [...]` next to `prerender = true` becomes
    `export const prerender = { entries: () => [...] }`. The old export stops the build and says so.
  - `app.isr` is gone, and the config names the new keys: `isr.staleWhileRevalidate` is `app.revalidate.stale`,
    `isr.serveStale: false` is `app.revalidate: { stale: false }`, and `isr.store`, `isr.maxEntries` and
    `isr.maxHosts` are `app.cache: { store, maxEntries, maxHosts }`.
  - A `CacheStore` passed as `app.cache` goes in `app.cache.store`. A store object in `fyrqo.config.ts` never reached
    the built server (the options reach it as JSON); the build now says so: pass it to `createApp` instead.
  - Workers KV entries are under `cache:` (`app.cache.store.prefix`), not `isr:`: the old copies are rendered again.
- e2d5110: `resource` takes a source (`resource(() => id.value, (id, { signal }) => …)`): a new value aborts the old request,
  and so does disposal. Resources with one `key` share one entry and one request, bounded by `gcTime` and
  `maxEntries`; `staleTime`, `keepPrevious`, `retry` and `refetchOn` (focus, reconnect, interval) are new options,
  and `status` and `updatedAt` join `data`, `loading` and `error`. `invalidate(key | prefix | test)` marks entries
  stale and fetches the ones in use. `mutation` runs a write with an optimistic update that is undone, on its own,
  when the write fails, and invalidates keys when it works (RFC 0016). Existing calls behave as before.
- 712760a: `backend.routes` (`include` / `exclude`) chooses which routes a build serves, on both runtimes, replacing `backend.mode`. A path in any rule (route lists, `headers`, `rateLimit`) is now a base covering everything under it, by whole segments (`/api` matches `/api/users`, never `/apiary`); `*` is one segment and `{ path, exact: true }` one path. Routes left out are not bundled or prerendered and answer 404; the static server follows the lists; `--include` / `--exclude` and `FYRQO_ROUTES_INCLUDE` / `FYRQO_ROUTES_EXCLUDE` narrow them at deploy time. Upgrading: `mode: 'api'` becomes `routes: { include: ['/api'] }`, `--mode api` becomes `--include /api`; a header or rate-limit rule like `/feed.xml` now also covers `/feed.xml/…`.
- 9335ae5: Route rules (RFC 0019 §7): one model for `cache`, `rateLimit`, `headers`, `cors`, `bodyLimit`, `timeout`,
  `revalidate` and `prerender`, at four levels: `rules` in the config by path, `export const rules` in a layout (for
  everything below it), a page or an endpoint, and `rules` in one method's `route()`. The most specific level wins per
  key, `null` turns a key off, and what a handler sets on its response still wins. `export const cache`, `rateLimit`,
  `revalidate`, `prerender` and the `headers` config keep working as shorthands. Paths take `**` (any number of
  segments). `revalidateTag()` can also purge a CDN by tag, only when the app asks: `app.cdn: { host }` for Cloudflare,
  Vercel or Netlify (credentials from environment variables, both runtimes), or `cdn` in `src/hooks.ts` with the app's
  own purge for any other CDN (TypeScript runtime). Tagged answers then carry the tag header. `fyrqo routes` prints each route's
  effective rules and where each came from; the OpenAPI document shows rate limits and `Cache-Control` per operation.
  On the static adapter a rate limit is a build error, and the other server-only rules are warnings. With `api.version`,
  an endpoint picked by its version header has its version's route rules (and the path rules of the URL requested), and
  a preflight gets the CORS of the version a request without the header would get; with `api.securityCheck: 'enforce'`,
  a missing credential's 401 comes after a rate limit's 429 and before a body limit's 413. Both runtimes.
  See [Route rules](https://www.fyrqo.com/docs/routing#route-rules).
- eb39d1c: `fyrqo routes` lists every route (page, endpoint or both) and whether `backend.routes`, narrowed by `--include` / `--exclude`, serves it, and warns about a path that matches no route. `bun create fyrqo --include /api --exclude /api/internal` writes the lists into the new app's config. In a terminal, `bun create fyrqo` asks for what the flags leave out (name, TypeScript or Rust, where it deploys, which routes it serves); `--yes` or no terminal takes the defaults.
- 93e5b9e: `route()` (params, query, body, responses) and a route's `search` take a schema from any source (RFC 0021): `s.*`,
  any Standard Schema library (Zod 4, Valibot, ArkType, Effect Schema), a JSON Schema object (TypeBox, a generated
  file, or one written `as const`, typed by the new `FromSchema`), or `type<T>()` for trusted input with no
  validation. A library validates its own schemas; one with Standard JSON Schema output documents them and runs on
  the Rust runtime, and `api.toJsonSchema` converts the others. A portable build names any input with no JSON Schema
  form instead of failing on the Rust side. Each schema's JSON Schema is built once: `parse()`, every request and
  every channel message used to rebuild it.
- b90b520: A script inventory and change reports (RFC 0018, PCI DSS 4.0 requirements 6.4.3 and 11.6.1). `fyrqo build` writes
  `dist/security/scripts.json`: every script each route's pages can run (inline ones by the `sha256-…` the CSP lists,
  files by URL with the `sha384-…` SRI checks), why it is there, and the security headers each path gets. With
  `security.report` (on in the strict preset), both runtimes compare each HTML page with it after the response, by
  content and never by nonce, and report a script or security header that differs once per route and process: to
  `securityReport` in `src/hooks.ts`, to a URL (`report: 'https://…'`, a JSON `POST`), or to the console. The response is
  never held or changed. `security.scripts` lists the app's own scripts with why. See
  [Headers & security](https://www.fyrqo.com/docs/security#script-inventory-and-change-reports).
- 1559b32: APIs get security schemes, versions and deprecation headers (RFC 0019), on both runtimes:
  
  - `api.security` (OpenAPI Security Scheme objects), `api.defaultSecurity` and `route({ security })` fill the
    document's `securitySchemes` and `security`. `security` takes only declared names once `fyrqo sync` has run.
  - No behaviour change: by default (`api.securityCheck: 'document'`) the schemes are documentation, and checking the
    credential stays the app's, in a guard or a `before` hook. `api: { securityCheck: 'enforce' }` opts in to a check
    on both runtimes: a request without the credential an operation needs gets a `401` problem with
    `WWW-Authenticate` before guards and hooks run.
  - `credentials(hook)` from `fyrqo/client`: the typed client answers a `401` challenge with the credential, then sends
    it with that operation's calls. Only the `'enforce'` check's own `401` (problem type
    `tag:fyrqo.com,2026:missing-credential`) is sent again; an app's `401` is not.
  - `api.version: { header: 'Api-Version' }` picks the `/v2/…` folder's endpoint by header; answers vary on it.
  - `route({ deprecated: '2026-12-01', sunset: '2027-06-30' })` sends `Deprecation` (RFC 9745) and `Sunset`
    (RFC 8594), and the typed client warns once per operation outside production.
- 0541676: Store state handed from the server to the browser, and saved copies, use a serialized form that keeps `Date`, `Map`, `Set`, `BigInt`, `URL`, `RegExp`, `undefined`, `NaN`, `±Infinity`, `-0` and shared or circular references (RFC 0016). A value it can't keep is an error naming where it is (and, for a saved copy, the store), never dropped. Copies saved in plain JSON by an earlier version still read. The Rust runtime writes the same bytes, and now parses JSON numbers exactly as `JSON.parse` does (it could be one unit off in the last place).
- 2cd1622: `server.profile` reads the server's memory while it runs, opt-in like `metrics` and `telemetry`, on the TS server
  (Bun, Node, Deno), the Rust binary and `fyrqo dev`. `GET /_fyrqo/profile` answers the process's memory; `?heap`
  downloads a heap profile: a V8 heap snapshot on Bun and Node (Chrome DevTools opens it), and on Rust, with
  `profile: { heap: true }`, dhat's profile of every allocation by where it was made, from a binary built with the
  profiler only then. Heap profiles hold the heap's contents, so outside `fyrqo dev` they need `FYRQO_PROFILE_TOKEN`,
  and with it set the endpoint wants that bearer token.
- 565da7d: The production server uses every core and leaves part of the CPU free (RFC 0026). `server.workers` (`'auto'`: every
  core the process may use) runs that many worker threads on Rust and processes sharing the port on TypeScript (Bun
  on Linux, Node, Deno on Linux), supervised: one that dies is started again, and a signal stops them all.
  `server.reserve` (0.1) keeps that share of the CPU free: above it, new requests wait in a queue of `server.queue`
  (1024), and a full queue answers `503` with `Retry-After: 1`, counted in the metrics; health and readiness answer at
  once. `--workers` and `FYRQO_WORKERS` set the count at deploy time. A TypeScript app that keeps state in one
  process's memory (the ISR cache, memory KV, rate limits, realtime channels) is told so when more than one worker
  starts. Upgrading: a TypeScript server now starts one process per core; set `server.workers: 1` for the old behaviour.
  The Rust profile endpoint reads its files off the worker threads.
- 590ae86: Sessions can live in a store of the app's own (RFC 0018). `SessionStore` (`get`, `set` with a TTL, `delete`, by the
  session's id) is exported from `fyrqo/server` with `kvSessionStore(kv, prefix)` and `memorySessionStore()`, and a
  handler made in code takes one as `app.session.store`; in Rust, `fyrqo::session::SessionStore` and
  `KvSessionStore`, given to `App::builder().session_store(…)`. The cookie then carries only the encrypted id, and
  `regenerate()` and `destroy()` delete the old id from the store. A store that fails now fails the request with a 500
  on both runtimes: the Rust runtime used to log a failed write or delete and send the answer anyway, so a sign-out
  could leave the session alive in `ctx.kv`. A store object in `fyrqo.config.ts` is refused, as it would reach the
  built server as JSON and quietly put sessions in the cookie.
- 8d86702: Who can change a store (RFC 0016): `readonly(signal)` and `writable: false` (no `$patch`, `$reset` or `$revert` on its type); `routes` (the instance ends, with its saved copy, when client navigation leaves them; a development error elsewhere, on the server too); and `provideStore(def, fn, { key? })` for an instance of a part of the page.
- 91f3743: Store lifecycle (RFC 0016): a baseline with `$revert`, `$commit`, `$dirty`, `$isDirty` and `$changes`; `$reset` by field; `$subscribe` and `select`; undo and redo with `history()` (`$undo`, `$redo`, `$canUndo`, `$canRedo`, `$batch`); an instance per key (`useStore(def, { key })`) and `$dispose`; `schema` (any Standard Schema) checking the server snapshot, saved copies and other tabs; `persist.maxAge`; the unsaved-changes guard (`guard: 'dirty'`); and, in development, `globalThis.__FYRQO_STORES__` for devtools.
- 01ec6cf: Stores on the server (RFC 0016): one instance per request in hooks, guards, loaders, actions, endpoints and rendering (it was a fresh one outside rendering); `scope: 'session'` (kept in the session, saved when it changed), `'app'` (one per server instance, optionally saved to a `persist.storage` driver) and `'browser'`; `handoff` (`true`, `false` or the fields that may reach the HTML; `app` stores send nothing by default); and `$queue` for async read-modify-write steps one at a time.
- 5949129: `app` stores and realtime rooms across server instances, through a broker the app brings (RFC 0016). `sync: true` on
  an `app` store publishes each change through `drivers.pubsub` in `src/hooks.ts` and applies the other instances'
  changes: per field, the later change wins on every instance (a time later than every change seen, then the instance's
  id), an instance ignores its own messages, and only the same `persist.version` is taken. Without a broker it warns
  once and stays per instance. `to(room)`, `broadcast` and `to('conn:<id>')` of a channel reach its connections on every
  instance through the same broker. `PubSub` is the interface (text messages by topic), `memoryPubSub()` from
  `fyrqo/server` the in-process one, and `pubsubConformance` from `fyrqo/test/drivers` checks an adapter of yours; no
  broker client ships. The Rust runtime has the same (`fyrqo::pubsub`, `App::builder().pubsub(…)`), with the same
  bytes, so TS and Rust instances can share a broker.
- ebd5a68: Stores on the Rust runtime (RFC 0016): a `defineStore` module in portable TS compiles to Rust, with its signals,
  computeds, getters, plain values and synchronous actions, and `useStore` works in components, loaders, actions,
  endpoints and hooks there. The scopes are the TS runtime's: `request` per request, `session` kept in the session as
  `fyrqo:<id>` (a session written by one runtime reads on the other), `app` per process behind a lock, `browser` fresh
  per use. A page that uses a store renders the same HTML and hands the browser the same `fyrqo-state` bytes on both
  runtimes. Async actions, `$queue`, `history`, resources and the other setup helpers, an `app` store saved by a
  driver, and `provideStore` are compile errors that name them, for now. See
  [State management](https://www.fyrqo.com/docs/state-management#stores-on-the-rust-runtime).
- f921f19: Supply chain (RFC 0018 §7). `fyrqo build --sbom`, or `sbom: true`, writes the app's SBOM to `dist/sbom.cdx.json`
  (CycloneDX 1.7): its npm packages as installed, with licenses and lockfile hashes, the packages bundled into the
  browser build (Fyrqo's runtime among them) marked `fyrqo:bundle: client`, and with the Rust runtime the server binary
  and the crates it is built from. Fyrqo's own releases now carry SBOMs for the npm packages and the crates, build
  provenance attestations for the tarballs, `.crate` files and SBOMs (`gh attestation verify`), and CI builds the
  tarballs and crates twice to check they are reproducible. See
  [Supply chain](https://www.fyrqo.com/docs/security#supply-chain).
- 5b47d3d: `server.telemetry` records a server span per request (continuing a W3C `traceparent` or starting a trace, sampled at `telemetry.sample`) and sends the spans and the metrics to an OpenTelemetry collector as OTLP/HTTP JSON, with no SDK to install. `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_SERVICE_NAME` and `OTEL_EXPORTER_OTLP_HEADERS` win over the config. Access logs gain `traceId` and `spanId`, audit events `traceId`, and `platform.trace.traceparent` carries the trace to the app's own calls. The queue is bounded and flushed on shutdown. Both runtimes; the Rust binary sends to a collector over plain HTTP.
- f78a7f7: Job helpers in `fyrqo/test` (RFC 0024). Nothing runs a job by itself in a test: `ctx.jobs.sent()` of `createContext`
  and `app.jobs.sent()` of `loadApp` list what was sent, and `runJobs(app)` (or `runJobs(ctx)`, or `runJobs()` for every
  open app) does at once what a server's runner would have done by the time `clock` says: due jobs, delayed jobs and
  retries once due, and the schedules' ticks since the last call. It resolves with each run's `outcome` and `error`.
  `createContext({ jobs: { name: module } })` checks sends by their schemas and runs them with the context's stores. On
  `loadApp(root, { runtime: 'rust' })` the same tests run against the Rust server, built with test hooks (the new
  `test` feature of `fyrqo-server`, which `fyrqo build` never turns on), and `clock` moves the server's time too.
  
  `createContext()`'s `ctx.sent` (new in this release) is `await ctx.jobs.sent()`.
- 3b9f745: `fyrqo/test` (RFC 0024): `loadApp(root, { runtime: 'rust' })` builds the app for the Rust runtime, starts the binary on a free port, and lets the same `testClient` tests run against it, so an app checks both runtimes with one suite. `testClient(app).as(values)` gives a client signed in with a real session cookie (both runtimes open it). `mockFetch` matches path parameters (`{id}`, `[id]`, `[...rest]`) and types the answers of the app's own operations. `loadApp` serves public files, takes `dev: false` for a production build, and `close()` (or `await using`) removes its build. Importing `fyrqo/test` from the app's own modules now fails the server build too, not only the browser build.
- a327112: `fyrqo/test` (RFC 0024): test an app at every level with `bun test`. `render` and `user` mount components and islands with live signals (preload `fyrqo/test/dom`), `html` and `hydrate` check the server HTML and its hydration, `createContext` calls loaders, actions and endpoints with in-memory storage, `testStore` gives a fresh store per test, `testClient` and `loadApp` call the whole app in-process with a cookie jar, and `clock` and `mockFetch` control time and the network.
- e6bc209: `server.tls` (or `FYRQO_TLS_CERT` / `FYRQO_TLS_KEY`) serves HTTPS from the built server: HTTP/2 or HTTP/1.1 by ALPN on one port, and on the Rust server HTTP/3 over QUIC on the same port, announced with `Alt-Svc`. A renewed certificate is used without a restart (Rust, Node; `server.tls.reload`). On Rust, `fyrqo build` adds the TLS stack (fyrqo-server's new `tls` feature) only when the config sets `server.tls`.
- 21d2c2a: Typed errors, response validation and a sturdier client (RFC 0019). The typed client's errors are typed by the statuses an endpoint declares in `responses`: `isApiError<typeof getUser>(e)` narrows `e.problem` by `e.status`, and `throw: false` resolves to `{ ok: true, data } | { ok: false, status, problem }` instead of throwing (`ApiResult`, `ApiErrorOf`). In `fyrqo dev` and tests, each endpoint's answer is checked against its declared schema, and a mismatch becomes a 500 problem naming the operation and the fields, with the same bytes on both runtimes; `api.validateResponses` turns it on or off per stage, and production builds carry none of it. `createClient` and each call take `timeout` (per try, `AbortSignal.timeout` semantics, combined with the call's `signal`), `retry` with `backoff()` (idempotent methods or an `Idempotency-Key`, exponential backoff with full jitter, `Retry-After` honoured), and `onRequest`, `onResponse` and `onError` hooks. An empty answer body now reads as `undefined` instead of `''`. See [Typed errors](https://www.fyrqo.com/docs/openapi#typed-errors).
- b7a7a2b: Typed forms (RFC 0019, RFC 0021). A page's `action` can `implement` a contract (a `POST` to the page), or be a
  `route({ body }, …)`, with a body schema of any source: `s.*`, JSON Schema, or a Standard Schema library. The post is
  validated before the action runs, form fields converted by the schema first, on both runtimes. Invalid input renders
  the page again with a `400`, and `form.values`, `form.errors` and `form.issues` typed from the schema: a form that
  shows its errors without JavaScript. A validation-only library schema in an action fails a Rust build, as a route's
  does. See [Typed forms](https://www.fyrqo.com/docs/data-loading#typed-forms).
- f733d53: Webhooks that follow the Standard Webhooks specification, on both runtimes (RFC 0019). `sign(payload, secret)` from `fyrqo/server` returns the `webhook-id`, `webhook-timestamp` and `webhook-signature` headers for a delivery. `verifyWebhook(request, secret)` checks the signature (constant time, several signatures, a list of secrets for rotation), the timestamp's window (`tolerance`, 300 s by default) and replays (in memory, bounded, or `store: ctx.kv`), returns `{ id, timestamp, body, payload }`, and throws a `400`, `401` or `409` `HttpError` otherwise. `api.webhooks` lists the events an app sends in the OpenAPI document's `webhooks`, with their payload schemas, and types them as `ApiWebhooks` in `fyrqo/client`.

### Patch Changes

- 11800de: A page with client navigation goes into the back/forward cache again. The router saved the scroll position with
  `history.replaceState` on `pagehide`, also when the page was being put into the cache, and Chrome evicts a page that
  writes history then (Lighthouse: "Page prevented back/forward cache restoration"). It now writes it only when the
  page is unloaded for good; a cached page comes back with its scroll position anyway.
- dfff199: A client that disconnects mid-request is no longer reported as an application error: the abort of
  `ctx.request.signal`, or an `AbortError` from work made with it, reaches neither `handleError` nor the error log
  (`fyrqo dev` prints one quiet line), and the unread answer is a 499. Other errors are reported as before, even
  after the client left. The Rust server already ends the handler with the connection and reports nothing.
- f5d2146: The Rust server compresses a page many visitors get the same bytes of once, not on every request. Each brotli run
  allocated about 1 MB of tables, which raised the server's peak memory under load by 9 MB (now 32 MB, as before).
  A cached copy is keyed by a SHA-256 of the body, so it only ever stands for the same bytes, and an answer private
  to one client (`Set-Cookie`, `Cache-Control: private` or `no-store`) is never kept.
- f0f75f0: Client navigation leaves a defined custom element as it is while the server sends the same markup for it, and replaces it with a new one when the markup changes. It used to make the element's attributes and children those the server sent, which stripped the roles, states, slots and tab stops a component library's element (`<pm-segmented>`, `<pm-tabs>`) sets on itself and its children: after a navigation to the same page, a Prismora segmented control lost its radios' roles and keyboard access.
- 6b24b1a: `fyrqo dev` updates open pages in place instead of reloading them: a page, component or server change is morphed into the page (scroll, focus, typed input, unchanged islands and stores keep their state), a CSS-only change swaps the stylesheets, and only a config change reloads. Every file the build reads is watched, so a package linked from outside the project (`file:`, `link:`, a workspace) or CSS and modules imported from another folder update the page too.
- 3fabc32: Client navigation no longer runs an inline module script again when it brings back one it has already run. Chromium keeps every inline module it runs until the page closes, so the island loader, run again on each visit to a page with islands, grew the page by about 1 KB per navigation. Code that should run on every page listens to `fyrqo:navigate-end`.
- dfff199: The Rust server answers a `route()` or page-action body over `bodyLimit` that has no `Content-Length` with the 413, as
  the TS server does, instead of reading it as a missing body (a 400). A client that leaves while the first request
  waits for `onStart` (hosts that start on first request) gets a 499 and the app runs nothing for it.
- 4c3f05e: The Node server lets go of a streamed page as soon as the visitor leaves. It used to keep the render and its brotli
  compressor until the process ended (about 200 KB each) when the visitor left while the page waited for its next part.
- 841617e: Two public types are stricter, found by the new type tests of every export (RFC 0020). `provide(ctx, value, fn)`
  checks `value` against the context's type instead of widening the type to fit it: `provide(theme, 'blue', fn)` on a
  `'light' | 'dark'` context is now a type error. `render()` of `fyrqo/test` takes what a component renders
  (`JSX.Element`, or a function that returns one) instead of `unknown`.
- 9726231: Rust runtime: routes are matched without regular expressions (14× faster per lookup, the same matches as the TS router, checked against it); session keys are derived once instead of per request; a schema's `pattern` is compiled once in both runtimes; and the `format` rules (`email`, `uri`, `uuid`, dates) and number parsing are one source for both runtimes, so an email with a non-ASCII space is now rejected by Rust as it was by TS. Dependencies updated to their current lines (RustCrypto AES-GCM 0.11, HKDF 0.13, SHA-2 0.11, rusqlite 0.44, syn 3), and gzip uses the zlib-rs backend.
- 73c14c7: Back and Forward to a reading position the page is not tall enough for yet no longer lose it. The browser stopped the restore short, and the router wrote that shorter position into the history entry when the scroll ended, so a page that restores its own place, or a reload, went to the wrong place. The entry now keeps the position the visitor left, the router goes there as the page grows, and it gives up once the visitor scrolls.
- cbbfcfa: An app with `app.session` and no session keys in production no longer makes an error on every request: its keys
  are read once, and the requests that don't use the session cost what they did without one (under load, a fifth
  less memory). The Rust runtime no longer copies the page's head scripts and island loader on every render when
  there is no CSP nonce; the loader is made once.
- 01ca56e: The static adapter lists, at the end of the build, the routes a static host can't serve and why (a dynamic route without `prerender = { entries }`, an endpoint's other methods, a page's `action`), where it used to name only dynamic pages and skip the rest without a word.

## 0.10.0

### Minor Changes

- 7d4a6bc: The control-flow components and `<Image>` follow their data once an island is live (findings 73 to 77 of the GPT audit of 2026-12-12). Each kept something from an earlier value, so a screen that changes records could show one record and act on another.
  
  - **`<Show>` with a function of the value.** `<Show when={user.value}>{(u) => …}</Show>` ran the function once while `when` stayed truthy. **Before:** changing `user` straight from Ada to Bea left the label on Ada, and a button in it still acted for Ada (only a change through `null` rendered Bea). **Now:** another truthy value (another object, or `1` to `2`) calls the function again and disposes what the previous call rendered. JSX children still render once while `when` stays truthy.
  - **`<For>` takes a `key`** (RFC 0016, part 3). The number `<For>` passes is the row's position **when the row was created**: rows are kept when the list is reordered, so after `[A, B]` became `[B, A]`, a handler reading `rows[index]` in the first row (now B) reached A. The guide now says what that number is. With `key={(row) => row.id}`, rows are matched by key, not object identity, and `children` gets the item and the row's current position as accessors: `{(row, index) => <li>{index() + 1}. {row().name}</li>}`. A refetched list (new objects, the same keys) keeps each row, its focus and what was typed into it, and updates only what changed; two items with the same key get a row each, in order. Without `key` nothing changes, and the types follow the props, so existing code compiles as before. The server and the Rust runtime render a keyed list as they render any list (`KeyedForProps` is exported for its props).
  - **`reset()` of an `<ErrorBoundary>`.** **Before:** when the children failed in their first render, Retry did nothing: no new attempt, and the fallback stayed, unless something the children read had changed. **Now:** each `reset()` renders the children again exactly once, whether they failed while rendering first, again on a retry, or in an update after mounting. A `reset` kept from an earlier fallback does nothing once the children render.
  - **`<Await>` in the browser.** **Before:** when the value changed from request A to request B, A settling after B rendered B's region again: a newer record's unsaved input was replaced by a new, empty one. **Now:** only the current value's outcome renders the region again. An older promise that resolves or rejects later is ignored, and the region renders again only when its value changes or that value's promise settles. The streaming guide now says how waiting works in the browser: each `<Await>` shows its own `fallback`, and a `<Suspense>` fallback is the server's.
  - **`<Image>` in an island.** **Before:** it computed its markup once, so bound `src` and `alt` kept the first record's while a native `<img>` beside it moved on. **Now:** the same `<img>` follows `src`, `alt`, the dimensions and `srcset`, and it becomes a `<picture>` (or back) when the source changes between a plain and a responsive image. The server's markup, its automatic priority image and hydration are unchanged.
  
  The client runtime grows by 150 bytes (3,682 to 3,832 B brotli; its budget goes from 3.6 KB to 3.75 KB). `<Image>` grows by 113 bytes (1,355 to 1,468 B, inside its 1.5 KB budget).

### Patch Changes

- c34321e: TypeScript compiled to Rust gives the answer TypeScript gives, or the build stops at the expression and says what to write instead (findings 64 to 66 of the GPT audit of 2026-12-12). Each case built and answered HTTP 200 on both servers, with a different body from the native binary.
  
  - **Optional chains over method calls.** A `?.` that found `null` or `undefined` only skipped the next step, so the methods after it ran on the missing value. **Before:** with no `?city=`, `city?.trim().toLowerCase() ?? 'all'` gave `"undefined"` in Rust (`"all"` in TypeScript) and `city?.split(',') ?? ['all']` gave `["undefined"]`, which could narrow a report to a city called "undefined". **Now:** a `?.` that finds a nullish value ends the whole chain with `undefined`, the arguments of later calls included, as ECMAScript does; members, computed members (`a?.[i]`), methods and array callbacks alike, nested chains each on their own. `?.()` stops the build: every function portable code can call exists. With them, `ctx.url.searchParams.get(name)` and `ctx.request.headers.get(name)` are `null` for a missing name in Rust too (they were `undefined`, so `=== null` was false and JSON left the key out), and a ctx field read further (`ctx.locals.user.name`, `ctx.params.id.length`) reads that property: it gave the whole `user`, and the id itself.
  - **`new Date(text).toISOString()`.** The text was converted to a number, so every date string gave `1970-01-01T00:00:00.000Z`: `new Date('2026-12-12T15:15:30+05:30')` was the epoch, not `2026-12-12T09:45:30.000Z`. **Now:** a string is read in the ECMAScript date-time format, as JavaScript reads it: `2026-12-12` (UTC), `2026-12`, `2026`, `±YYYYYY` years, `THH:mm`, seconds, any number of fraction digits, `Z` or `±HH:mm`, `24:00`, a day past the month's end rolling over, and the limits of a Date. A number is cut towards zero (`new Date(-1.5)` was a millisecond early). An Invalid Date throws a RangeError, as `toISOString` does (it gave 1970). A date-time without an offset is local time in JavaScript, and the Rust runtime does not know the server's time zone, so it throws there, as text outside the format does (each engine reads that its own way); written as a literal, either one stops the build, as does `new Date(year, month, …)`, whose second argument was dropped. One grammar is checked against the JavaScript engine for both runtimes (`crates/fyrqo/tests/fixtures/dates.json`).
  - **`date()` and `toTime()` from `fyrqo/fmt`** read one grammar on both runtimes, now written in their documentation. Rust refused an offset after a date alone (`2026-12-12Z` was `Invalid Date`, `2026-12-12` in TypeScript) and took a colon anywhere in an offset (`+0:200`); TypeScript read the years 0 to 99 as 1900 to 1999, wrote `NaN-NaN-NaN` for a time past a Date's range, and threw for a value that is no number or string, where Rust gave `Invalid Date`.
  - **`split('')`** gave the UTF-16 units of the text, and Rust held half of an emoji as U+FFFD: `'Order 📦 paid'.split('').join('')` gave `Order �� paid`. **Now:** `split('')` stops the build, with `[...text]` (characters, the same on both runtimes) as what to write instead. A separator only known when the code runs that turns out empty throws where JavaScript's answer would hold such a half; for text without one, and for every other separator (next to an emoji, around one, at a limit), the answer is JavaScript's.
  
  The client bundles do not change. `fyrqo/fmt` grows by 62 bytes minified (42 gzip).
- c0a05d9: A form saved after client navigation sends the record on screen, and a slow navigation that fails keeps the page it left (findings 57 to 61 and 70 of the GPT audit of 2026-12-12).
  
  - **Fields outside the form.** A field tied to a form with `form="order"` (before the form or after it), and a file chosen in one, kept what was typed for the previous record: the router only reset the fields inside a form that changed. **Before:** after a link from `/invoices/1` to `/invoices/2`, Save sent invoice 1's extra text and its `invoice-one.pdf` with invoice 2. **Now:** a field's record is its form owner's, wherever the field is; a hidden field tied that way counts as one of the form's own, and a file is dropped when the record changes. The same record (a refresh, an answer on the same page) keeps the draft.
  - **Checkboxes and radios without a `value`.** Taking the next record's defaults wrote `value=""` on them. **Before:** a box checked on the second record sent an empty value, and an action comparing it with `'on'` saved `false`. **Now:** they keep the `value` the server sent, none included, and a missing `value` and an empty one are different defaults.
  - **Form-associated custom elements** (a component library's field that sends its value through `ElementInternals`, such as Prismora's) kept the previous record's live value when both records sent the same default. **Now:** at a changed record (its form goes elsewhere or carries another hidden id, or its form owner changed), such an element is replaced by a fresh one, which starts from the default the server sent. On the same record it is left alone, with what was typed into it.
  - **A slow navigation that fails.** Once the `+loading` page showed, the page under it had been taken out, which disposed its islands: when the navigation failed and a `fyrqo:navigate-error` handler kept the visitor on the page, the editor came back mounted again, with its draft lost. **Now:** the page under the `+loading` page stays in place, hidden (the outlet shows only the placeholder, through a slot of its shadow root; the placeholder's markup now sits in a `<div slot="fyrqo-loading">` with `display: contents` inside the outlet), and comes back as it was. When the next page arrives, the page under the placeholder is morphed into it as without one: an island both pages have lives on, as after a fast navigation, and one that goes is disposed once.
  - **Fields named like the form's properties.** The submit handler read `form.action` and `form.enctype`, which are the form's fields of those names when it has them. **Before:** a hidden `name="action"` sent the POST to `/[object HTMLInputElement]`, and a field named `enctype` turned a multipart form into a URL-encoded one. A field named `id` made the morph take the form for another one on every page, so a form answered on its own page lost what was typed in it. **Now:** the router reads the attributes. The button's `formaction`, `formmethod`, `formenctype` and `formtarget` still come first; a relative `formaction` is now resolved against the page's `<base href>` as the browser does (it was resolved against the page's address), and a `method` other than `post` or `dialog` is sent as `GET`, as the browser sends it (it was sent with that method).
  - **`searchParam()` and client navigation.** It followed Back and Forward only. **Before:** a toolbar island that stayed mounted while a link changed `?filter=due` to `?filter=paid` still showed `due`. **Now:** it reads the URL when a navigation ends (`fyrqo:navigate-end`), so a refused or overtaken navigation changes nothing and a redirect gives the final URL; its listeners go with the island.
  
  No option or export is added, and neither server changes: what the server received in the first, second, third and fifth cases was checked on the TS and the Rust server alike. The client router grows by 452 bytes (5498 to 5950, 5.37 KB to 5.81 KB brotli; the budget goes from 5.38 KB to 5.82 KB), and the store with its helpers by 21 bytes (2750 to 2771; budget 2.70 KB to 2.71 KB).
- 2609623: Stores, resources, realtime calls and the page cache keep what was saved and send what was asked once (findings 62, 63, 67, 68, 69, 71 and 72 of the GPT audit of 2026-12-12).
  
  - **Resources that share a `cacheKey`.** Each kept its own idea of which fetch was the latest, while their data was one. **Before:** two islands with `cacheKey: 'orders-grid'`, the first answering late with an old snapshot, both showed the fresh result, then the old one, and the session cache kept the old one. **Now:** resources under one key share `data`, `loading` and `error`, and the fetch started last, by any of them, is the one applied; an older answer arriving later is dropped.
  - **Two app versions in two tabs.** Messages between tabs carried no version, so a tab merged another version's fields as they were. **Before:** during a deploy, the previous release's tab saved 25 dollars and the next release's tab, which keeps cents, showed 25. **Now:** each message carries the store's `version`, and a tab takes only messages of its own, before any field or its clock moves; a message from an earlier Fyrqo, without a version, is ignored too. Each tab keeps its values until it is reloaded, and `migrate` upgrades the saved copy when a newer tab loads it.
  - **Saving off from the start.** An edit made while `enabled` was false removed the saved copy. **Before:** with `units: 'imperial'` and `lang: 'fr'` saved, changing only the units deleted both, and granting left English. **Now:** only switching saving off removes the copy; edits made while it is off stay in memory and are merged with the saved copy when it is granted.
  - **A custom `StorageDriver` that fails.** **Before:** a `get` that threw made `useStore` throw, one that rejected was taken for "nothing saved" and the next edit wrote the defaults over the copy, and a `set` that failed left an unhandled rejection. **Now:** a failure, thrown or rejected, is reported to the page's `error` event (`reportError`); after a failed read nothing is written over the copy until a read works, and after a failed write the next change writes every field again.
  - **Realtime calls before the connection is open.** **Before:** a call that timed out while waiting for the server's `hello` was still sent when the `hello` came, so a retry ran it twice; and with an IPC transport whose link was ready before the `hello`, the first call was never sent. **Now:** a call that times out or meets `close()` before it left is never sent; one made while connecting waits through a reconnection, within its timeout; the waiting frames leave once both the link and the `hello` are there, in either order. A call that was sent and then timed out or lost its connection still fails, and may have run: retry a mutation with an id the channel checks (the realtime guide shows how).
  - **A page cache store that answers late.** **Before:** when `revalidatePath` came while a render's write was being answered, that render deleted the page's key once the answer came, removing the newer copy a later render had stored in the meantime. **Now:** the writes of one page are made in order, on the TS server and the Rust runtime alike: a later render's write waits for that answer and the delete after it.
  
  No option or export is added. The store grows by 47 bytes (1750 to 1797 brotli; budget 1.75 KB to 1.76 KB), and the store with its helpers by 95 bytes (2771 to 2866; budget 2.71 KB to 2.80 KB).

## 0.9.1

### Patch Changes

- c81a580: What is chosen inside an open menu, dialog or drawer stays chosen (client navigation).
  
  The client router gives an open `popover`, `<dialog>` or `historyLayer` a history entry, so Back closes it, and steps back over that entry when the overlay is closed another way. That step arrives a moment later. A link followed by the same click that closed the menu raced it: when the new page arrived first (a page fetched ahead, or a fast server), the router wrote the page's entry over the menu's, and the late step then walked back out of it. **Before:** the visitor chose "Changelog" in a header menu, saw it, and a moment later was on the page they came from again, with the changelog one Forward away. The same happened to a form sent from a dialog that closes on submit, to a link on the page clicked while a menu was open (the click dismisses the menu), and to a link in a drawer that lets go of its `historyLayer` as it closes. **Now:** the navigation waits for that step, and the page chosen gets one entry on top of the page it was chosen on. Back from it is that page with the overlay closed, Forward is the page chosen.
  
  Three neighbours of it are fixed with it:
  
  - **A menu inside a drawer.** A link in the inner overlay left the outer one's entry in history: on the way back from the new page, one press of Back did nothing. Every entry of an open overlay is now left, in one step, before the page gets its own.
  - **A link to a place on the same page (`#id`) inside an overlay.** The browser added the place's entry on top of the overlay's, a modal dialog stayed open over the place it had scrolled to, and Back led to the entry of a menu that was no longer there. The overlay is now closed and its entry left first: the page scrolls to the place, which is one entry, and `:target` matches it.
  - **`refresh()` and `navigate(href, { replace: true })` while an overlay is open** replaced the overlay's entry and left the page's own under it. They now replace the page's entry.
  
  Nothing changes for an app without overlays, and no option or export is added. A navigation out of an overlay that is still open now takes one step back in history before it writes its entry (a few milliseconds), where it used to replace the overlay's entry at once. The client router grows by 69 bytes (5394 to 5463, 5.27 KB to 5.33 KB brotli; the budget goes from 5.28 KB to 5.35 KB).

## 0.9.0

### Minor Changes

- 6a19af3: `assetsPrefix` moves the files the build writes, and the URL prefix they are served under, from `/_fyrqo/` to a path of your choice: island code and shared chunks, the stylesheet with its fonts and images, the images `<Image>` encodes (`img/`), the catalog chunks of translated islands (`i18n/`), the client router and its loading pages. Both runtimes follow it: `server.static.immutablePrefix` defaults to it, and the service worker and the adapters' `_headers` and routing rules use it. With the default, a build writes what it wrote before. Realtime channels stay at `/_fyrqo/ch/<name>`, which is part of the protocol with clients built elsewhere.
  
  Adapter authors: the context has `assetsPrefix`.
- 2b5fe4d: The Cloudflare adapter has two more options:
  
  - `worker`: the Worker module (queues, crons, Durable Objects), relative to `srcDir`. Default `worker.ts`. Messages name the file in use.
  - `maxGzip`: Rust Workers: the gzip size over which the build warns. Default 3 MiB, the free plan's limit; set `10 * 1024 * 1024` on a paid plan.
  
  An adapter can now name files that run only on the server (`serverOnly`); the build fails when browser code imports one. `src/worker.ts` is guarded this way when the Cloudflare adapter is set, and no longer in apps that deploy elsewhere.
- 6df4998: The folders Fyrqo reads by convention can be renamed: `routesDir` (default `routes`), `channelsDir` (`channels`) and `hooksFile` (`hooks`), each a place inside `srcDir`, on both runtimes. On the Rust runtime a file is the middleware module or a channel by where the app keeps it, so a `hooks.ts` elsewhere in the sources is an ordinary module.
- 63f9ca0: `app.islands` sets when islands start loading: `visibleMargin` (how far outside the viewport a `client:visible` island starts, default `200px`), `idleTimeout` (the longest wait for an idle browser, default 2000 ms) and `idleFallback` (the wait in a browser without `requestIdleCallback`, default 200 ms). The build writes them into the island loader, so they add no bytes.
- 2e07545: Two ISR values become options: `app.isr.store.prefix` (the key prefix of cached pages in Workers KV, default `isr:`, in both runtimes) and `app.isr.maxHosts` (how many hosts `revalidatePath` remembers for a custom cache store without `keys()`, default 256). In the Rust Worker crate, `WorkersKvCache` is built with `WorkersKvCache::new(kv, prefix)`.
- 652d5bb: Seven values that were fixed are config options now, each with the value it had as its default:
  
  - `images.maxPixels`: the largest source image accepted (40 000 000 pixels).
  - `og.dir`: the folder of the link preview images in the output (`og`).
  - `icon.prefix`: the URL folder the app icons are served from (`/icons/`).
  - `i18n.fuzzyMatch`: how alike an old and a new source text must be for `fyrqo i18n extract` to keep the translation as `fuzzy` (0.6).
  - `pwa.offline.cachePrefix`: the name prefix of the service worker's caches (`fyrqo-`). Two apps on one origin need a prefix each, or each deletes the other's cache.
  - `preferences.storageKey`: the `localStorage` key reader preferences are mirrored to (`fyrqo-prefs`).
  - `preferences.guardTimeout`: the longest a prerendered page stays hidden while the head script swaps it for the reader's locale (300 ms).
- 3ad822c: Everything Fyrqo does without being asked now has a switch, on both runtimes, and the docs list them under "On by default" in the configuration reference. New options:
  
  - `app.viewport`: the content of the `<meta name="viewport">` tag, or `false` for no tag.
  - `app.etag: false`: no `ETag` and no 304 on pages and `json()` responses.
  - `app.islands.preload: false`: no `modulepreload` for `client:load` islands.
  - `server.static.etag: false` and `server.static.lastModified: false`: no validators on static files.
  
  Fixed: `fontPreloads: 0` preloaded every basic-Latin font of the stylesheet instead of none.
- fd356a7: Reader preferences (`preference()`) are mirrored to the `localStorage` key `fyrqo-prefs`, no longer `fyrqo:prefs`. A persisted store named `prefs` saves under `fyrqo:prefs` too, and each save erased the reader's preferences, so a prerendered page fell back to the defaults.
  
  On a statically hosted site, a reader's saved preferences are read from the new key, so they start from the defaults once. To keep the old key, set `preferences: { storageKey: 'fyrqo:prefs' }`. Sites that render on a server are not affected: they read the cookie.
- 8ded1b0: Three fixed values become options, in both runtimes: `realtime.maxQueuedBytes` (how many bytes of frames may wait for one client before it is disconnected, default 1 MiB), `i18n.crawlers` (the user agents never redirected by `Accept-Language`, replacing the built-in list) and `i18n.redirectStatus` (the status of the redirect to the detected locale, default 302).
- f5c4355: Server-only code and public environment variables (RFC 0015). The build now keeps the line between server and browser code, and [Server and browser code](https://www.fyrqo.com/docs/server-and-browser-code) lists exactly what the browser receives.
  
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
- 83d2a13: `workDir` in the config moves Fyrqo's work folder (`.fyrqo`: generated types, generated Rust, caches and the dev server's files) as a whole. Nothing changes for an app that doesn't set it.
  
  - The folder can't be inside `outDir`.
  - `rust.genDir` now defaults to `rust` in `workDir` (the same `.fyrqo/rust` as before, unless `workDir` is set).
  - An app with a Rust crate that moves the folder sets `FYRQO_WORK_DIR` in `.cargo/config.toml`, so `fyrqo::routes!()` and `fyrqo_worker::bindings!()` find it outside the Fyrqo CLI.
  - For adapter authors: `types` and `devPlatform` receive the work folder as `workDir`. The dev session's folder, which was `workDir`, is now `sessionDir`.

### Patch Changes

- a069f56: Six boundaries the earlier fixes left open. Found by the GPT audit of 2026-12-11, findings 01, 03, 04, 09, 17 and 25.
  
  - **Build cleanup (finding 01).** `outDir` is emptied by every build, and it was judged by how its path is written. It is now judged by where it really is: a symlinked parent folder that leads into the sources, or sources that are themselves a symlink, are refused like the folder they point to. The check also knows more of what the build reads: the Rust crate (`backend.crate` and the workspace members), `routesDir`, `channelsDir`, `hooksFile` and `serverOnly.dirs` wherever they really are, the translation catalogs, the files of `data`, the config file and `node_modules`. The build checks again just before it deletes, so a folder given to `build()` directly, or a symlink made after the config was read, is covered too. The Cloudflare adapter and the embedded Tauri app accept only a `dir` that is a folder of its own inside `outDir`, as the static adapter does; `dir: '../src'` used to empty the sources.
  - **Shared ISR pages (finding 03).** The render that is stored for everyone no longer sees the visitor who caused it. On the TS runtime it inherited that request's `ctx.locals`, so a page under `revalidate` that read `ctx.locals.user` stored the first visitor's page and served it to the rest; `ctx.locals` is now empty in that render, as it already was on the Rust runtime, and the request has no cookie or other header of the visitor's. **If a cached page's loader relies on something the hooks put in `ctx.locals`** (a database client, say), that render now fails, the page is not cached and every request renders it: create it where the loader can reach it without the hooks. On both runtimes, whether a request is answered from the shared copy is now decided before the cache is read: hooks that call `ctx.setHeader('cache-control', 'private')` (or `no-store`) or set a cookie before `resolve(ctx)` get that request a render of its own, with its `ctx.locals`, where it used to get the shared copy and lose the header. The guide says what a cached page is made from ([Rendering modes](https://www.fyrqo.com/docs/rendering#isr-incremental-regeneration)). Also on the Rust runtime: a page rendered for the request (`x-fyrqo-cache: MISS`) was sent with `Age: -1`; it is `0`.
  - **Offline cache (finding 04).** The service worker of `pwa` reads its own cache only: offline it searched every cache on the origin, so a page from another app there, or from an older build not yet deleted, could be shown. It follows the stored response's `Vary`, where it ignored it for pages: a URL that answers by `Accept` no longer shows one representation as the other. `precache` pages are asked for as pages (`Accept: text/html`); a URL with a page and an endpoint used to store the endpoint's answer. A response marked `private` is not kept, like `no-store`: the 0.8.1 release note said both and the worker checked `no-store` only. When a stored URL starts to answer `no-store` or `private`, its older copies are deleted as that answer arrives, at install as well. A copy reached through a redirect is stored as a plain answer, so a visit can be given it offline.
  - **Prefetched pages (finding 09).** With client navigation, the router now bounds what it fetches ahead. A prefetched page is let go by its own timer when `prefetchTtl` has passed; it used to stay until the next prefetch, so the last pages hovered stayed in memory for as long as the tab was open. At most 32 pages and 8 MB of HTML are held: past either, the oldest go first, and a request nothing waits for is stopped. Both limits are fixed for now (options for them need an RFC). The guide shows where `data-reload` is needed: at a security policy the router cannot know, set by a loader, the hooks, a proxy or the host. The client router grows by 101 bytes (5.17 KB to 5.27 KB brotli; budget 5.28 KB).
  - **Vercel static headers (finding 17).** A `null` in `headers` (a removal) now reaches the files Vercel's CDN serves. Its routes cannot take a header away, so the removal is written into the rule that sets the header: that route leaves out the paths where a later rule removes it, and a public file or prerendered page gets the same headers as the function's responses. Before, `'/embed/*': { 'X-Frame-Options': null }` under a `/*` rule that set it left the header on static files in `/embed/`. A removal that cannot be written this way stops the build with the rule and the files named: of a header Vercel adds to static files itself (`Cache-Control`, `ETag`, `Last-Modified`, `Accept-Ranges`, `Age`, `Content-Disposition`, `Access-Control-Allow-Origin`), on a path where a static file is.
  - **Static output with prefix locales (finding 25).** With `i18n.routing: 'prefix'` the build writes `index.html`, the page that opens the source locale from `/`. It replaced a `public/index.html` of the app's own (a language chooser, say) in the built output, without a word, in the static adapter and in hybrid prerendering, on both runtimes. The page is now part of the output plan that is checked before anything is written: a `public/index.html`, or a route that writes `index.html`, stops the build with both named. Give your page another name (`public/languages.html`). A build without a home page in the source locale writes no such page and leaves yours alone, as before.
- dcc417e: Seven fixes. Found by the GPT audit of 2026-12-11, findings 33, 36, 37, 39, 40, 45 and 52.
  
  - **ISR** (33): a page render that began before `revalidatePath()` no longer puts its result in the cache after it, in the TS and the Rust runtime. Its visitor gets the page it read; the next request renders the page again. This covers the path, its query-string variants and its copies in other locales.
  - **Cloudflare Pages** (36): a folder is excluded from the Function as a whole only when no route can match a URL inside it. `assetsPrefix: '/brand/assets/'` no longer hides the page at `/brand/profile`, and `public/blog/cover.png` no longer hides `/blog/[slug]`. Files now come before prerendered pages in `_routes.json`, and a shared folder with more files than the 100 rules allow is excluded as a whole with a build warning that names it.
  - **Persisted stores** (37): a field changed before an asynchronous storage read finishes is kept, merged with what the read returns, and saved.
  - **Persisted stores across tabs** (52): two tabs that change different fields of one store inside the save delay both keep both changes, and a field both changed ends with one value everywhere, also after a reload. Tabs now send the changed fields with a timestamp; a tab still running the previous version ignores the new messages (and the other way round) until it reloads.
  - **`--root`** (39): `fyrqo build --root apps/site` reads the `.env` files of `apps/site`, as a build run from that folder does, instead of the ones in the folder the command was run from. Variables of the real environment still win.
  - **`workDir` inside `srcDir`** (40): generated files there are no longer read as sources by the build's JavaScript check, and `fyrqo dev` no longer rebuilds because of its own output.
  - **tsconfig** (45): two presets that extend the same base are no longer reported as a tsconfig that extends itself.
- 81e93df: Hydration no longer writes a `style` the server already wrote: every element with a bound or spread `style` had it set again as its island started, with the same text, which a MutationObserver reports and the browser recalculates styles for.
- 8c2b1b7: Client navigation no longer starts the islands a second time on a page whose host adds a script before Fyrqo's (Cloudflare's email decoder does, on pages with text shaped like an address). The island loader was run again, and every island already on the page was hydrated by a second owner: lists were drawn twice or more, and one click was handled more than once. A script that only moved is now kept, and the loader runs once per document. The same happened without a host's script when a visitor went from a page with islands to one without and back. Found by the GPT audit (Prismora finding D1, Fyrqo finding 46).
- 62704d6: Eight fixes where the Rust runtime and the default build differed from the TS runtime. Found by the GPT audit of 2026-12-11, findings 21, 34, 38, 41, 42, 43, 44 and 54.
  
  - **Uploads** (21): on the Rust runtime, a file field of a `multipart/form-data` form reaches `await ctx.request.formData()`. `form.get(name)` used to be `null` for it; it is now a file with `name`, `type`, `size` and `lastModified`, read as text with `await file.text()`. Its bytes stay in the request body, which `server.limits.bodyBytes` bounds. `arrayBuffer()`, `bytes()` and `stream()` stop the build with a message. For Rust code of your own: `fyrqo::js::Value` has a new `File` variant, so a `match` on `Value` that lists every variant needs an arm for it.
  - **`fetch` in a loader** (34): the build error no longer recommends `ctx.fetch`, which does not exist. It names what works today: a `rust:` function, or `portable: false` for an app that runs on the TS runtime only. The guide no longer lists `fetch` as portable. The `setTimeout` and `setInterval` error names `await sleep(ms)`.
  - **`import.meta.env.DEV` and `process.env.NODE_ENV`** (38): a page that reads either no longer fails the portable check, and the Rust build gets the same values as the TS bundle: `false` and `"production"` in a build, `true` and `"development"` in `fyrqo dev`.
  - **Iteration** (41): on the Rust runtime, `for…of`, array spread and array destructuring read a string by code point (they read nothing before), and a value that is not iterable throws as in JavaScript instead of looping zero times. `xs.keys()`, `xs.values()` and `xs.entries()` on an array or a string return what JavaScript returns. An object literal, a number, `null`, a `FormData` or `ctx.url.searchParams` in those places stops the build.
  - **Key order** (42): on the Rust runtime, `Object.keys`, `Object.values`, `Object.entries`, spread and JSON output list an object's integer keys first, in ascending order, then the others in insertion order.
  - **`replaceAll`** (43): on the Rust runtime, `$$`, `$&`, `` $` `` and `$'` in the replacement are filled in as JavaScript fills them, and an empty pattern matches between UTF-16 code units.
  - **Rounding** (44): on the Rust runtime, `Math.round` is exact next to a half (`0.49999999999999994` is `0`), rounds a negative half toward +∞ and keeps `-0`; `toFixed` keeps the sign of a negative number that rounds to zero (`(-0.001).toFixed(2)` is `"-0.00"`).
  - **White space** (54): on the Rust runtime, `trim()`, `parseFloat` and `Number(string)` use JavaScript's white space: a byte-order mark (U+FEFF) is trimmed, U+0085 is not. `ctx.request.text()`, `ctx.request.json()` and a stored file's `text()` drop a leading byte-order mark, as `fetch` bodies do.
- 63ce826: Client navigation keeps what the visitor did. Found by the GPT audit of 2026-12-11 (findings 35, 47, 48, 49, 50, 51, 53, 55 and 56).
  
  - **A guard that says no finds the page untouched (finding 47).** A `beforeNavigate` guard that took longer than `showAfter` to answer was asked while the `+loading` page had already replaced the content: the editor's island was disposed, and a visitor who chose to stay found the draft gone. The `+loading` page now waits for the guards; progress (`data-nav`, `navigation.state`) shows meanwhile.
  - **Saving a second record sends that record (finding 48).** The morph kept a field it found again and only updated its attributes, so a field edited on `/records/1` still held the edit on `/records/2` (`value` "Ada draft", default "Bea"), and Save there sent the first record's draft. A field now keeps what was typed only while the server sends the same thing for it: the same default, name and type, in a form that goes to the same address with the same hidden fields. Otherwise it shows what the server sent, and a chosen file is dropped. `refresh()` and a form posted back to its own page keep a draft, as before.
  - **A `<details>` the visitor opened stays open from page to page (finding 53).** The next page's markup had no `open`, so the morph removed the one the visitor had just set, though the guide promised it would stay. `open` on a `<details>` or `<dialog>` is now the visitor's while the server sends what it sent before, and the server's once it sends the other. A `<dialog open>` the server sends is no longer closed and opened again by every navigation, and stays dismissed once dismissed.
  - **Refusing Back or Forward leaves history in its order (finding 49).** A guard that refused a traversal was followed by `history.pushState()` for the page on screen, which cut off or reordered the entries after it: after 1 → 2 → 3, Back to 2 and a refused Forward, Forward was dead and Back opened 3. Each entry now knows its place (`fyrqoIndex` in its state), and a refused step is walked back with `history.go()`.
  - **Forward returns to the reading position, as Back does (finding 50).** The position was saved only before the router's own push, so a page left with Back had none for Forward: after reading record 2 at 1,470 px and going Back, Forward opened it at the top. The entry on screen now keeps its position up to date (on `scrollend`, or once a `scroll` has rested where that event is missing, and on `pagehide`), and a page loaded again (a reload, Back from another site) opens where it was left.
  - **Enhanced forms send what the browser would send (finding 51).** A `GET` form and a URL-encoded `POST` sent a file field as the text `[object File]` and a line break as `%0A`; a browser sends the file's name and `%0D%0A`. The router now converts the fields as HTML specifies, and sends `application/x-www-form-urlencoded` without the charset a fetch adds.
  - **A form answered on its own page leaves the visitor at the answer (finding 55).** A `POST` that came back to the same URL (a validation error) scrolled to the top and moved the focus to the heading or the page's `autofocus`, away from the error. The reading position and the focus now stay, unless the answer marks where to look: the first `aria-invalid="true"`, or else an `autofocus` the page did not have before.
  - **A form answered with JSON or a file shows that answer (finding 35).** The router posted the form, saw that the response was not HTML and called `location.assign()` with its URL: a second request, a `GET`, whose response replaced the result (or a method error on a route that only takes `POST`). The answer the router already holds is now shown instead: a response with `Content-Disposition: attachment` is downloaded under its name; JSON, text, CSV, a PDF or a picture opens as the browser shows it; any other type (SVG, XML) is downloaded, because opened from the copy the page holds it would run as a page of the app. The form's request is the only one.
  - **After a redirect, `afterNavigate` and `fyrqo:navigate-end` report where the navigation ended (finding 56).** A link to `/legacy` that redirected to `/records/2` reported `nav.to.pathname === '/legacy'`, so page-view analytics recorded an address the visitor never saw. `nav.to` is now the final URL in both.
- acfc681: The package's page on npm shows the full README (what Fyrqo is, the quick start, routing, stores, deployment, the comparison) instead of four commands and a link that did not resolve there. It is generated from the repository's README, with every link made absolute.
- 8c4475c: A streamed page (`<Suspense>`) without an island no longer sends the island loader. On both runtimes it was sent with the first bytes of every streamed page, about 1 KB compressed, whether or not anything on the page needed it. It is now sent once, right after the first HTML that holds an island: with the shell when the shell has one, or with the first streamed region that brings one.

## 0.8.1

### Patch Changes

- 46821f0: Fixes from an external audit of the client runtime and release tooling:
  
  - An effect that throws no longer stays dirty and blocks later updates; other queued effects still run.
  - `store()`: writes apply in order, a load that finishes after a write no longer overwrites it, and a store switched off drops its stored copy.
  - Client navigation submits `multipart/form-data` forms as multipart (`formenctype` included) and leaves `text/plain` forms to the browser.
  - The PWA worker never caches `no-store` or `private` responses, in precache as well as at runtime.
  - An island removed while its code loads is not hydrated afterwards.
  - Head merging during client navigation keeps the next page's element order and reuses unchanged elements.
  - A page under its own path rules for `Content-Security-Policy` or another document policy is reached by a full page load, so the browser applies its policies. Prefetched pages expire from memory, a `no-store` page is never kept, and posting a form drops them all.
- 67bcb02: Compiler, router and build fixes from the audit:
  
  - The Rust build runs a `catch` handler before the `finally` block, as JavaScript does.
  - A `switch` statement compiles again (it failed every build), tries each case before a `default`, and honours fall-through and `break`.
  - The Rust build passes on the optional arguments of built-ins (`parseInt(s, radix)`, `split(sep, limit)`, `includes`/`indexOf`/`startsWith`/`endsWith` positions, `concat(a, b)`), and an argument it can't pass on is a compile error instead of being dropped.
  - An index route (`/catalog`) wins over a sibling optional or rest route (`/catalog/[...path]`) that would match nothing, on both runtimes.
  - `href()` encodes a slash in a single `[param]` as `%2F`, so the link matches back to the same value; `[...rest]` params keep their slashes.
  - `href()` inlining leaves calls to a local function that shadows the imported `href`.
  - Two routes that would write the same file (`/` and `/index`, a `/404` route and the generated `404.html`, a route and a file in `public/`) stop the static or hybrid build with both names.
  - The Rust build prerenders dynamic pages from their `entries()`, like the TS build.
  - Domain-based locales get their generated `sitemap.xml`.
  - A schema `pattern` the Rust runtime can't compile (lookaround, backreferences, `\p{…}`) stops the build of a portable app; the openapi guide lists the portable syntax.
- f2ab395: Fixes from an external review of the server, data and deployment code, in the TS and Rust runtimes alike:
  
  - Reading an expired SQLite `ctx.kv` key no longer erases a value written for it meanwhile.
  - ISR never stores a page marked `private` or `no-store` (a page's `cache`, or a loader's `ctx.setHeader`). On Rust, regenerated pages keep the request's locale and typed `search`.
  - A page and an endpoint at one URL send `Vary: Accept`, so caches keep the HTML and the JSON apart.
  - Static files: `If-Range` with a weak ETag sends the whole file (a matching `Last-Modified` date still resumes), and `HEAD` ignores `Range`.
  - The AWS Lambda adapter keeps already-encoded (gzip…) bodies intact.
  - The Vercel adapter applies `security`, `headers` and `server.static` to files served from its CDN too.
  - `fyrqo build` refuses an `outDir` that would delete the project, `srcDir` or `publicDir`; the static adapter's `dir` must be inside `outDir`.
  - A realtime client with more than 1 MiB of unsent frames is disconnected (it reconnects) instead of growing the server's memory.
- 320d3a4: Security fixes, the same on the TS and Rust runtimes:
  
  - **Compression cache:** only a shareable copy of a hashed asset is cached compressed: a `GET` answered `200` with an `ETag`, no `Set-Cookie`, and no `no-store` or `private`, keyed by path and `ETag`. Before, any response under `/_fyrqo/` was cached by path alone, so a `POST` to an asset's URL could make later visitors get the app's 404 page as that asset, and one visitor's page could be served to the next.
  - **Channels over SSE:** a POSTed frame needs the session's token (`x-fyrqo-channel-token`), which only the client that opened the stream receives, in its `hello` frame; the public `conn.id` is no longer enough to send frames as another connection. POSTs are taken only for SSE sessions and only when `sse` is among `realtime.transports`. Rust session ids and tokens now come from a CSPRNG (the OS's, or `crypto.getRandomValues` on Workers).
  - **Request URL on Node:** the URL is built from `Host` plus the request's path, so a target like `//evil.example/transfer` is a path on this site and no longer changes the origin the cross-site check compares against. An invalid `Host` gets `400` from the built-in server (Node, Bun) and the Rust server, where `Host` and `X-Forwarded-Host` can no longer change the path that is served.
  - **Redirects:** the trailing-slash redirect's `Location` is a path (`/about?x=1`), no longer a full URL, and leading slashes collapse to one there and in the i18n redirect from the source locale's prefix, so `/en//evil.example` no longer redirects to `//evil.example`.
- 8ad9eae: Fixes from a security review, in the TS and Rust runtimes alike:
  
  - Request bodies: a `"__proto__"` key no longer becomes the prototype of the validated object (`route()` bodies, realtime contracts), so it can't supply values for optional fields. It stays an ordinary key, as in Rust.
  - `{...props}` leaves out `onclick: "…"`-style keys and names no attribute can have, on the server and in the browser, so props from data can't add script or break out of the tag.
  - `revalidatePath('/blog')` now drops a translated page's cached copies in every locale (`/blog`, `/es/blog`, `?lang=es`); with `i18n` it dropped none.
  - Rust: `fmt.date` and `toTime` treat a time zone with a non-ASCII character as an invalid date instead of panicking.
- cc070d6: More fixes from the security review, in the TS and Rust runtimes alike:
  
  - A malformed escape in the path (`/blog/%E0`) is the app's 400 page, as in Rust, not a 500 without the security headers; the last-resort 500 page gets the header rules too.
  - Headers a hook sets with `ctx.setHeader` (a rotated session cookie…) now reach endpoint responses, not only pages.
  - Realtime on Cloudflare: `ctx.locals` with text outside ASCII (`{ user: '李雷' }`) no longer fails the channel with a 500.
  - Rust: `multipart/form-data` bodies are read as forms (text fields), as in TS, so a `route()` with a body schema accepts them.
  - Rust: a Range end past u64 is clamped as in TS (it was a 416), and an `If-Modified-Since` with out-of-range parts no longer overflows.
  - The hosts `revalidatePath` remembers for cache stores without `keys()` are bounded (the latest 256), so clients sending many `Host` values can't grow the server's memory.

## 0.8.0

### Minor Changes

- 8d4790d: `app.isr.serveStale` (default `true`, the behaviour so far): past `revalidate`, `true` serves the cached page at once and renders a fresh one behind it; `false` makes the request wait for a fresh render (still one render for requests arriving together), and `Cache-Control` drops `stale-while-revalidate` so CDNs don't serve an old copy either. Both runtimes.
  
  Fixed: a copy older than `revalidate` + `isr.staleWhileRevalidate` is no longer served from a store that keeps it (the in-memory store, and every store in the Rust runtime): it renders fresh.
- 634d975: `fyrqo` depends on `oxc-parser` alone: a fresh app installs 4 packages instead of 14, and `fyrqo` lists no `peerDependencies` (RFC 0013, amended). The packages of external tools and optional features are your app's own dev dependencies: Fyrqo finds them in your app, and a build that needs one that is missing stops with the command that installs it. Each feature's docs start with that command, the CLI page lists them all, and `fyrqo add images | icons | og | cloudflare | tauri` runs it. `magic-string` is replaced by a small module of Fyrqo's own; compiled output is unchanged.
  
  **Upgrading from 0.7.** Apps using `<Image>`, app icons, og images, Cloudflare or Tauri install those packages themselves:
  
  ```bash
  bun add -d @jsquash/avif @jsquash/jpeg @jsquash/oxipng @jsquash/png @jsquash/resize @jsquash/webp  # <Image> with JPEG, PNG, WebP or AVIF files
  bun add -d @resvg/resvg-wasm                                   # an SVG `icon`
  bun add -d satori @resvg/resvg-wasm @fontsource/inter          # `og` link preview images
  bun add -d wrangler @cloudflare/workers-types                  # the Cloudflare adapter (typed bindings, local dev)
  bun add -d @tauri-apps/api                                     # fyrqo/tauri/client
  ```
  
  No migration command is needed: a build that misses one of them says which command to run. Apps that already installed `satori`, `@fontsource/inter`, `wrangler`, `@cloudflare/workers-types` or `@tauri-apps/api` (0.7's optional peers) keep them; what is new is the codecs and resvg, which 0.7 installed with `fyrqo`. Generated image file names change once (an SVG or GIF is now named by its bytes alone), and `fyrqo migrate one-package` adds `og`'s packages at `latest`.

### Patch Changes

- 817c313: Adapters are named by the path an app imports them from, `fyrqo/adapters/node` or `fyrqo/tauri`, in build messages and errors, not by the `@fyrqo/adapter-*` packages they replaced in 0.7. Code that compares `adapter.name` compares against the new names.
- 23d00e2: `href` imported from `fyrqo/router` (what `fyrqo migrate one-package` writes for `@fyrqo/router`) is inlined and route-checked again, and compiles to Rust: the compiler only knew the old name.

## 0.7.1

### Patch Changes

- f23bd2e: Build-time fixes: the inline locale and preference scripts escape `<`, `>`, U+2028 and U+2029 in config text, so a
  value cannot end the `<script>`; CSP hashes of `head` scripts end a script at `</script >` as browsers
  do; reading `#[derive(Data)]` attributes and og card HTML can no longer take exponential time, and an attribute with
  a `]` inside a string is read.
- f23bd2e: `date()` from `fyrqo/fmt` (TS and Rust) and `buildPath`/`href` run in linear time: a pattern with many unclosed `[`,
  or a `[...rest]` value with a long run of `/`, was quadratic. Output is unchanged.
- f23bd2e: Request validation no longer takes quadratic time on crafted input (ReDoS): a long run of digits in a number query
  param, path param or form field (`000…0x`), or an `s.string().email()` value full of dots, took seconds per request
  at 100 kB. The same values pass and fail as before. `buildUrl` and the OpenAPI path of a route are linear too.
- bd0050b: The service worker's registration script catches a failed registration. Leaving a page before it settled logged an uncaught `InvalidStateError` in Firefox (and failed tests that check for console errors); a missing worker only means no offline copy yet.

## 0.7.0

### Minor Changes

- f5f000e: Translation, phase 1 (RFC 0007). Add `i18n: { locales: ['en', 'es', 'ar'] }` to the config and write plain English: the compiler extracts JSX text, translatable attributes and `head` strings into gettext `.po` catalogs under `locales/` and compiles them into lookups (`fyrqo/i18n`: `t`, `m`, `plural`, `select`, `l`, `locale`, `locales`, `setLocale`). Locales live in the URL (`prefix-except-source`, `prefix`, `domain`, `query` or `none`), detected from the URL, a cookie and `Accept-Language` (never for crawlers), with `ctx.locale` in loaders, actions and endpoints, links, redirects and forms localized, unknown locale prefixes answered 404, `lang`/`dir`, `hreflang` alternates, canonical and `og:locale` in the head, one static page per locale and a sitemap, and per-locale island catalogs preloaded with the page. `setLocale()` switches language in place in one frame (the switch loads on first use). `fyrqo i18n extract|status|check|add|prune` manages the catalogs. `preference()` in `fyrqo/store` adds reader preferences kept in a cookie and rendered by the server before paint. Apps without `i18n` build byte for byte as before. The Rust runtime renders every locale the same as the TS runtime.
- 4f6094b: `fyrqo migrate one-package` moves an app from the `@fyrqo/*` packages to `fyrqo` alone. It rewrites imports such as `@fyrqo/adapter-node` to `fyrqo/adapters/node` in code and tsconfig, removes `@fyrqo/*` from `package.json` and depends on `fyrqo`; then run your install. An old import that has no public path now is reported, not changed. The old packages keep working until you run it: each one's last release re-exports its new path.
- 4f6094b: `fyrqo` installs 13 packages instead of 122 (RFC 0013). Link preview images (`og`) are drawn with `satori` and the Inter font, which are now optional peers: run `fyrqo add og` in an app that uses `og` (`fyrqo migrate one-package` adds them for you), and a build without them says so. `magic-string` 1.x.
- 24a76f5: Fyrqo is one package (RFC 0010). The adapters and the Tauri target are part of `fyrqo` now, under new import paths, and an app needs no other Fyrqo dependency:
  
  | Before | Now |
  | --- | --- |
  | `@fyrqo/adapter-node` (and every other adapter) | `fyrqo/adapters/node` |
  | `@fyrqo/adapter-cloudflare/runtime` | `fyrqo/adapters/cloudflare/runtime` |
  | `@fyrqo/target-tauri`, `@fyrqo/target-tauri/client` | `fyrqo/tauri`, `fyrqo/tauri/client` |
  
  `bunx fyrqo migrate one-package` makes these changes for you (imports, tsconfig and `package.json`).
  
  Every other import (`fyrqo`, `fyrqo/server`, `fyrqo/config`, …) is unchanged. `wrangler`, `@cloudflare/workers-types` and `@tauri-apps/api` are optional peers of `fyrqo`, installed by the apps that deploy there (`fyrqo add cloudflare` does it). The `@fyrqo/*` packages get one last release that re-exports the new paths, and are then deprecated; replace them in your imports and remove them from `package.json`. `fyrqo sync` writes the route, channel and API types for the new paths (`fyrqo/router`, `fyrqo/realtime`, `fyrqo/client`).
  
  `create-fyrqo`: new apps depend on `fyrqo` alone and import their adapter from `fyrqo/adapters/<name>`.

### Patch Changes

- e919d78: The service worker (`pwa.offline`) no longer downloads the whole build on a visitor's first page: at install it fetches the `precache` pages and the build files they load (named in their HTML, then imported statically), and caches other files when a page first uses them. On www.prismora.design that is about 80 files (0.9 MB) instead of 1,486 (10 MB). A cache that fails to answer now falls back to the network instead of failing the request (pages could hang with a module that never loaded), and one missing `precache` page no longer stops the worker from installing. Files a page shows from `public/` (its icon, images, fonts, the manifest) now have a copy offline too.

## 0.6.1

### Patch Changes

- a8cd6da: The default `Permissions-Policy` no longer names `browsing-topics`: browsers removed the Topics API, and Chrome logged a warning for the unknown feature in every page and frame.
- Updated dependencies [a8cd6da]
  - @fyrqo/config@0.6.1
  - @fyrqo/adapter-cloudflare@0.6.1
  - @fyrqo/adapter-rust@0.6.1
  - @fyrqo/data@0.6.1
  - @fyrqo/dom@0.6.1
  - @fyrqo/image@0.6.1
  - @fyrqo/serve@0.6.1
  - @fyrqo/server@0.6.1
  - @fyrqo/router@0.6.1
  - @fyrqo/adapter-bun@0.6.1
  - @fyrqo/realtime@0.6.1
  - @fyrqo/compiler@0.6.1
  - @fyrqo/openapi@0.6.1
  - @fyrqo/api-docs@0.6.1
  - @fyrqo/core@0.6.1
  - @fyrqo/fmt@0.6.1
  - @fyrqo/store@0.6.1

## 0.6.0

### Minor Changes

- 5787166: Responsive images (RFC 0005). `import hero from './hero.jpg'` gives an `ImageSource`, and `<Image src={hero} alt="…" sizes="…" />` from `fyrqo/image` renders a `<picture>` with AVIF and WebP sources and a fallback in the image's own format, `srcset` at `images.widths` (never upscaled) or at `1x`/`2x` for a fixed `width`, `width`/`height` against layout shift, `loading="lazy" decoding="async"` with `sizes="auto, …"`, and `fetchpriority="high"` on the first large image of each page (or the one marked `priority`). The build encodes with the Squoosh codecs (jSquash, WebAssembly, build time only) in a worker pool (`images.jobs`), caches by content in `.fyrqo/cache/images` and serves the files as immutable under `/_fyrqo/img/`; `fyrqo dev` encodes on demand. Files under `public/` listed in `images.public` are looked up by path, and other strings can go through a runtime loader (`'vercel'`, `'netlify'` or a URL template; the Vercel adapter writes the matching `images` config). The Rust runtime renders the same markup byte for byte. Image imports are now `ImageSource` objects (they were file URLs).
- 288d6b7: Link preview images: `og: true` draws a 1200 × 630 PNG for every prerendered page from its title and description (the built-in card or your `src/og.tsx`), and adds the `og:` and `twitter:` tags (RFC 0008).

### Patch Changes

- Updated dependencies [5787166]
- Updated dependencies [288d6b7]
  - @fyrqo/image@0.6.0
  - @fyrqo/compiler@0.6.0
  - @fyrqo/config@0.6.0
  - @fyrqo/core@0.6.0
  - @fyrqo/server@0.6.0
  - @fyrqo/dom@0.6.0
  - @fyrqo/adapter-cloudflare@0.6.0
  - @fyrqo/adapter-rust@0.6.0
  - @fyrqo/data@0.6.0
  - @fyrqo/serve@0.6.0
  - @fyrqo/router@0.6.0
  - @fyrqo/store@0.6.0
  - @fyrqo/realtime@0.6.0
  - @fyrqo/adapter-bun@0.6.0
  - @fyrqo/openapi@0.6.0
  - @fyrqo/api-docs@0.6.0
  - @fyrqo/fmt@0.6.0

## 0.5.0

### Minor Changes

- 2929509: Rust: `#[derive(fyrqo::Data)]` gives a type its exact TypeScript type and JSON Schema from serde's attributes (renames, tagged, adjacent and untagged enums, `skip`, `default`, `flatten`), so `rust:` imports return exact types in `rust.d.ts`. `fyrqo sync` writes `.fyrqo/rust/routes.rs` for apps with a crate: `fyrqo::routes!()` gives one type per route id with a params struct and `href`, and `AppBuilder::page_loader`, `page_action` and `endpoint` register handlers by route type. The Rust runtime supports `ctx.search`, `props.search` and `href()` with the same output as the TS runtime.
- 2929509: Typed routes (RFC 0004). `fyrqo sync`, `dev` and `build` write `.fyrqo/types/routes.d.ts`, and types take a route id: `PageProps<'/blog/[slug]'>` reads `data` from the page's loader and `form` from its action, `RequestContext<'/blog/[slug]'>` and `LayoutProps<'/blog'>` type `params`. The compiler fails the build when an id doesn't match its file (`routes.checkIds`). `href('/blog/[slug]', { slug }, { search, hash })` from `fyrqo` and `fyrqo/navigation` builds type-checked links, inlined when its arguments are literals. A page or endpoint can `export const search = s.object(…)` to get a parsed, defaulted and typed `ctx.search` / `props.search`; invalid values fall back to their defaults, or answer 400 with `routes.invalidSearch: '400'`. The API client (`createClient`) takes route ids typed from endpoint handlers (`json()` is now typed), and `connect('chat')` is typed from `src/channels`. `fyrqo migrate typed-routes` rewrites generic `PageProps<T>` uses; the generic forms keep working. The starter uses route ids.

### Patch Changes

- Updated dependencies [2929509]
  - @fyrqo/router@0.5.0
  - @fyrqo/compiler@0.5.0
  - @fyrqo/config@0.5.0
  - @fyrqo/server@0.5.0
  - @fyrqo/openapi@0.5.0
  - @fyrqo/realtime@0.5.0
  - @fyrqo/dom@0.5.0
  - @fyrqo/adapter-cloudflare@0.5.0
  - @fyrqo/adapter-rust@0.5.0
  - @fyrqo/data@0.5.0
  - @fyrqo/serve@0.5.0
  - @fyrqo/adapter-bun@0.5.0
  - @fyrqo/api-docs@0.5.0
  - @fyrqo/core@0.5.0
  - @fyrqo/fmt@0.5.0
  - @fyrqo/store@0.5.0

## 0.4.0

### Minor Changes

- 9b8f2b0: `fyrqo add cloudflare` installs the Cloudflare adapter with wrangler and the Workers types, writes a `wrangler.jsonc` (or lists the keys to remove from an existing config) and sets the adapter in `fyrqo.config.ts`. `bun create fyrqo --adapter cloudflare` starts a new Workers app. The new Cloudflare guide covers setup, bindings, dev, `src/worker.ts`, channels, storage, Rust, environments and migration.
- 9b8f2b0: Channels on Cloudflare Workers run on Durable Objects, one per room, with WebSocket hibernation: the build adds the `FYRQO_CHANNELS` binding and the `FyrqoChannels` class (declared with `exports`, or a migration when the app uses `migrations`). New client option `connect(name, { room })` joins a room on connect, on every host. `cloudflareAdapter({ realtime: 'isolate' })` keeps the previous behaviour.
- 9b8f2b0: `fyrqo dev` on Cloudflare runs `src/worker.ts` in a local Worker under `wrangler dev` (it needs Node.js on `PATH`): Durable Objects and Workflows answer your loaders, queue messages reach `queue`, and `POST /_fyrqo/dev/scheduled?cron=…` runs `scheduled`.
- 9b8f2b0: Cloudflare bindings are typed and work in dev (RFC 0003):
  
  - `fyrqo sync` (and `fyrqo dev`) run `wrangler types` on your `wrangler.jsonc` and write `.fyrqo/types/cloudflare.d.ts`, so `ctx.platform.env.DB` is a `D1Database` in loaders, actions, endpoints, hooks and channels, with the binding types imported from `@cloudflare/workers-types` (no runtime globals next to the DOM lib). Without wrangler, `platform.env` is a plain record and one line says what to install. `wrangler` and `@cloudflare/workers-types` are optional peer dependencies.
  - `fyrqo dev` gives loaders real local bindings (KV, D1, R2, queues, vars, `.dev.vars` secrets) through Wrangler's `getPlatformProxy()`, kept across rebuilds, restarted when `wrangler.jsonc` changes, and stopped on exit. Data is kept in `.wrangler/state`, shared with `wrangler dev` (`dev.persist` to change it).
  - Adapters can provide `types` and `devPlatform` hooks.
- 9b8f2b0: Cloudflare: an optional `src/worker.ts` adds queue, cron, email and tail handlers and Durable Object, Workflow and entrypoint classes to the Worker next to Fyrqo's `fetch`. The build checks them against `wrangler.jsonc` (Durable Object classes, `triggers.crons`, queue consumers), typegen types Durable Object stubs from the real classes, and islands can't import the file. New `fyrqo/cloudflare` entry point: `platformContext(env, ctx)` gives that code the same `ctx.kv` and `ctx.db` loaders get.
- 9b8f2b0: Cloudflare: the app's own `wrangler.jsonc` drives the deploy (RFC 0003):
  
  - Workers with static assets are the default. `fyrqo build` writes `dist/cloudflare/wrangler.json` (your config, plus `main`, `assets` and the compatibility settings Fyrqo's output needs), `worker/` and `assets/`, and a `.wrangler/deploy/config.json`, so `wrangler deploy` and `wrangler dev` work from the project root with no flags. `cloudflareAdapter({ target: 'pages' })` keeps the Pages layout.
  - An older `compatibility_date` is raised to the date Fyrqo is tested at, with a build note; `nodejs_compat` is added to your flags. Setting `main` or `assets.directory` yourself is a build error.
  - `fyrqo build --cf-env staging` (or `CLOUDFLARE_ENV`, or the `env` option) flattens one Wrangler environment with Wrangler's inheritance rules.
  - New options: `target`, `config`, `env`, `runWorkerFirst` (`false` by default: static files first; `'routes'` runs the Worker first for every route). The Cloudflare defaults live in `@fyrqo/config/defaults`, and the Rust Worker's `worker` crate version comes from there too.
- 9b8f2b0: `ctx.files`: a file store next to `ctx.kv` and `ctx.db`, on R2 (`data.files: { driver: 'r2', binding }`) or a folder (`driver: 'fs'`). ISR pages can live in Workers KV, shared by every isolate: `app.isr.store: { driver: 'cloudflare-kv', binding }`. `CacheStore.set` receives an optional `{ ttl }`.
- 9b8f2b0: `ctx.platform` is typed: it is the new `Platform` interface (exported by `fyrqo` and `fyrqo/server`), empty until an adapter's generated declarations fill it in. Casts written for `unknown` keep compiling. Channel handlers get it too, as `conn.platform`.
- 9b8f2b0: Rust on Cloudflare: `fyrqo sync` writes typed bindings to `.fyrqo/rust/bindings.rs` (include them with `fyrqo_worker::bindings!();`), `ctx.platform.cloudflare()` gives the `worker::Env` (`fyrqo_worker::CloudflarePlatform`), and a `#[fyrqo::export]` function may take `ctx: &fyrqo::Ctx` first to reach the platform (hidden from its TypeScript signature).
- 9b8f2b0: Portable Cloudflare bindings: compiled-to-Rust code may use `ctx.platform.env` vars and secrets and the common KV, D1, R2 and queue calls (other bindings are build errors that say what to do). `ctx.files` works on the Rust runtime (R2 on Workers, a folder on the Rust server), `isr.store: cloudflare-kv` too, and stored files gain `text()` and `json()`.
- 9b8f2b0: Rust on Cloudflare: `#[fyrqo::scheduled]`, `#[fyrqo::queue("name")]` and `#[worker::durable_object]` in the server crate become the Worker's cron and queue handlers and exported classes, `src/worker.ts` is bundled next to the Wasm, and channels run on Durable Objects (WebSocket included) as on the TS runtime.

### Patch Changes

- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
  - @fyrqo/adapter-cloudflare@0.4.0
  - @fyrqo/realtime@0.4.0
  - @fyrqo/server@0.4.0
  - @fyrqo/config@0.4.0
  - @fyrqo/data@0.4.0
  - @fyrqo/router@0.4.0
  - @fyrqo/compiler@0.4.0
  - @fyrqo/adapter-rust@0.4.0
  - @fyrqo/dom@0.4.0
  - @fyrqo/serve@0.4.0
  - @fyrqo/openapi@0.4.0
  - @fyrqo/adapter-bun@0.4.0
  - @fyrqo/api-docs@0.4.0
  - @fyrqo/core@0.4.0
  - @fyrqo/fmt@0.4.0
  - @fyrqo/store@0.4.0

## 0.3.1

### Patch Changes

- d287d7d: Islands hydrate: they adopt the HTML the server sent instead of rendering it again, so entrance animations
  (`@starting-style`, CSS animations) play once, images and custom elements inside are kept, and focus, scroll and
  selection survive. The server marks dynamic children inside islands with `<!--[-->…<!--]-->` (both runtimes); an
  island whose HTML doesn't match is rendered from scratch, with a warning in `fyrqo dev`. Islands also always
  hydrate within a bounded time: idle waits have a timer, and a `client:visible` island whose content has no box
  (`display: none`) no longer waits forever. RFC 0006.
- Updated dependencies [d287d7d]
  - @fyrqo/dom@0.3.1
  - @fyrqo/server@0.3.1
  - @fyrqo/compiler@0.3.1
  - @fyrqo/config@0.3.1
  - @fyrqo/adapter-rust@0.3.1
  - @fyrqo/serve@0.3.1
  - @fyrqo/adapter-bun@0.3.1
  - @fyrqo/realtime@0.3.1
  - @fyrqo/api-docs@0.3.1
  - @fyrqo/core@0.3.1
  - @fyrqo/data@0.3.1
  - @fyrqo/fmt@0.3.1
  - @fyrqo/openapi@0.3.1
  - @fyrqo/router@0.3.1
  - @fyrqo/store@0.3.1

## 0.3.0

### Minor Changes

- 71c7e5d: App icons and PWA from the config (RFC 0002):
  
  - `icon`: one SVG (or a PNG of at least 512×512) gives `favicon.ico`, an SVG favicon, the Apple touch icon, manifest icons (plain and maskable), and Tauri's desktop and mobile icons. Their tags are added to every page, unless `app.head` has its own. Cached between builds.
  - `pwa`: a web app manifest from the config (any member can be passed through), and by default a service worker: build files cached for good, pages network-first with the last copy offline, an optional `fallback` page, a new cache per build. Registered by one inline script that the CSP hashes. No worker in dev.
  - `fyrqo tauri init` and Tauri builds write the icons when `icon` is set, instead of a placeholder.

### Patch Changes

- Updated dependencies [71c7e5d]
  - @fyrqo/config@0.3.0
  - @fyrqo/adapter-rust@0.3.0
  - @fyrqo/dom@0.3.0
  - @fyrqo/serve@0.3.0
  - @fyrqo/server@0.3.0
  - @fyrqo/adapter-bun@0.3.0
  - @fyrqo/realtime@0.3.0
  - @fyrqo/api-docs@0.3.0
  - @fyrqo/compiler@0.3.0
  - @fyrqo/core@0.3.0
  - @fyrqo/data@0.3.0
  - @fyrqo/fmt@0.3.0
  - @fyrqo/openapi@0.3.0
  - @fyrqo/router@0.3.0
  - @fyrqo/store@0.3.0

## 0.2.0

### Minor Changes

- 8a659ca: Response headers and security from the config, the same on every host and both runtimes (RFC 0001):
  
  - `headers`: rules by path (`{ '/*': { 'X-Robots-Tag': 'noindex' } }`, `null` removes) for pages, endpoints and files, and in `_headers` on static hosts.
  - `security`: `X-Content-Type-Options` and `Referrer-Policy` (on by default, as before), and, when asked for, `Strict-Transport-Security`, `X-Frame-Options`, `Cross-Origin-Opener-Policy`, `Permissions-Policy` and a Content Security Policy with the hashes of every inline script Fyrqo writes, computed at build time, so it works for prerendered, rendered, streamed and cached pages alike.
  - Streamed regions end with `<fyrqo-swap>` instead of an inline script each, so a page's inline scripts are the same on every request.
  - Removed: `noTransform` (it also stopped Cloudflare's compression). Write `{ '/*': { 'Cache-Control': '…, no-transform' } }` if you need the header.

### Patch Changes

- Updated dependencies [8a659ca]
  - @fyrqo/config@0.2.0
  - @fyrqo/server@0.2.0
  - @fyrqo/serve@0.2.0
  - @fyrqo/dom@0.2.0
  - @fyrqo/adapter-rust@0.2.0
  - @fyrqo/adapter-bun@0.2.0
  - @fyrqo/realtime@0.2.0
  - @fyrqo/data@0.2.0
  - @fyrqo/router@0.2.0
  - @fyrqo/compiler@0.2.0
  - @fyrqo/openapi@0.2.0
  - @fyrqo/api-docs@0.2.0
  - @fyrqo/core@0.2.0
  - @fyrqo/fmt@0.2.0
  - @fyrqo/store@0.2.0

## 0.1.7

### Patch Changes

- @fyrqo/adapter-bun@0.1.7
  - @fyrqo/adapter-rust@0.1.7
  - @fyrqo/api-docs@0.1.7
  - @fyrqo/compiler@0.1.7
  - @fyrqo/config@0.1.7
  - @fyrqo/core@0.1.7
  - @fyrqo/data@0.1.7
  - @fyrqo/dom@0.1.7
  - @fyrqo/fmt@0.1.7
  - @fyrqo/openapi@0.1.7
  - @fyrqo/realtime@0.1.7
  - @fyrqo/router@0.1.7
  - @fyrqo/serve@0.1.7
  - @fyrqo/server@0.1.7
  - @fyrqo/store@0.1.7

## 0.1.6

### Patch Changes

- @fyrqo/adapter-bun@0.1.6
  - @fyrqo/adapter-rust@0.1.6
  - @fyrqo/api-docs@0.1.6
  - @fyrqo/compiler@0.1.6
  - @fyrqo/config@0.1.6
  - @fyrqo/core@0.1.6
  - @fyrqo/data@0.1.6
  - @fyrqo/dom@0.1.6
  - @fyrqo/fmt@0.1.6
  - @fyrqo/openapi@0.1.6
  - @fyrqo/realtime@0.1.6
  - @fyrqo/router@0.1.6
  - @fyrqo/serve@0.1.6
  - @fyrqo/server@0.1.6
  - @fyrqo/store@0.1.6

## 0.1.5

### Patch Changes

- Updated dependencies [754de3e]
- Updated dependencies [d40d334]
  - @fyrqo/dom@0.1.5
  - @fyrqo/server@0.1.5
  - @fyrqo/adapter-bun@0.1.5
  - @fyrqo/adapter-rust@0.1.5
  - @fyrqo/api-docs@0.1.5
  - @fyrqo/compiler@0.1.5
  - @fyrqo/config@0.1.5
  - @fyrqo/core@0.1.5
  - @fyrqo/data@0.1.5
  - @fyrqo/fmt@0.1.5
  - @fyrqo/openapi@0.1.5
  - @fyrqo/realtime@0.1.5
  - @fyrqo/router@0.1.5
  - @fyrqo/serve@0.1.5
  - @fyrqo/store@0.1.5

## 0.1.4

### Patch Changes

- Updated dependencies [c8d9233]
  - @fyrqo/dom@0.1.4
  - @fyrqo/adapter-bun@0.1.4
  - @fyrqo/adapter-rust@0.1.4
  - @fyrqo/api-docs@0.1.4
  - @fyrqo/compiler@0.1.4
  - @fyrqo/config@0.1.4
  - @fyrqo/core@0.1.4
  - @fyrqo/data@0.1.4
  - @fyrqo/fmt@0.1.4
  - @fyrqo/openapi@0.1.4
  - @fyrqo/realtime@0.1.4
  - @fyrqo/router@0.1.4
  - @fyrqo/serve@0.1.4
  - @fyrqo/server@0.1.4
  - @fyrqo/store@0.1.4

## 0.1.3

### Patch Changes

- Updated dependencies [8a1cb78]
- Updated dependencies [8a1cb78]
- Updated dependencies [8a1cb78]
- Updated dependencies [8a1cb78]
- Updated dependencies [8a1cb78]
- Updated dependencies [8a1cb78]
  - @fyrqo/dom@0.1.3
  - @fyrqo/server@0.1.3
  - @fyrqo/core@0.1.3
  - @fyrqo/compiler@0.1.3
  - @fyrqo/router@0.1.3
  - @fyrqo/store@0.1.3
  - @fyrqo/openapi@0.1.3
  - @fyrqo/realtime@0.1.3
  - @fyrqo/adapter-bun@0.1.3
  - @fyrqo/adapter-rust@0.1.3
  - @fyrqo/api-docs@0.1.3
  - @fyrqo/config@0.1.3
  - @fyrqo/data@0.1.3
  - @fyrqo/fmt@0.1.3
  - @fyrqo/serve@0.1.3

## 0.1.2

### Patch Changes

- f4442ff: TSX accepts any attribute on custom elements (`<pm-button variant="soft">`), and `fyrqo dev`, `fyrqo build` and `fyrqo sync` write `.fyrqo/types/assets.d.ts`, so `import './app.css'` type-checks with TypeScript 6.
- Updated dependencies [f4442ff]
  - @fyrqo/core@0.1.2
  - @fyrqo/dom@0.1.2
  - @fyrqo/router@0.1.2
  - @fyrqo/server@0.1.2
  - @fyrqo/store@0.1.2
  - @fyrqo/compiler@0.1.2
  - @fyrqo/openapi@0.1.2
  - @fyrqo/realtime@0.1.2
  - @fyrqo/adapter-bun@0.1.2
  - @fyrqo/adapter-rust@0.1.2
  - @fyrqo/api-docs@0.1.2
  - @fyrqo/config@0.1.2
  - @fyrqo/data@0.1.2
  - @fyrqo/fmt@0.1.2
  - @fyrqo/serve@0.1.2

## 0.1.1

### Patch Changes

- Updated dependencies [87cca62]
  - @fyrqo/serve@0.1.1
  - @fyrqo/fmt@0.1.1
  - @fyrqo/data@0.1.1
  - @fyrqo/openapi@0.1.1
  - @fyrqo/api-docs@0.1.1
  - @fyrqo/realtime@0.1.1
  - @fyrqo/adapter-rust@0.1.1
  - @fyrqo/adapter-bun@0.1.1
  - @fyrqo/router@0.1.1
  - @fyrqo/server@0.1.1
  - @fyrqo/compiler@0.1.1
  - @fyrqo/dom@0.1.1
  - @fyrqo/config@0.1.1
  - @fyrqo/core@0.1.1
  - @fyrqo/store@0.1.1

## 0.1.0

### Minor Changes

- First public release: compiled signals with inferred islands, file routing with loaders, actions and endpoints, streaming SSR, prerender and ISR, client-only pages, optional client navigation, global stores with optional persistence, middleware, and adapters for Bun, Node, Deno, Cloudflare, Vercel, Netlify, AWS Lambda and static hosting.

### Patch Changes

- Updated dependencies
  - @fyrqo/adapter-bun@0.1.0
  - @fyrqo/compiler@0.1.0
  - @fyrqo/core@0.1.0
  - @fyrqo/dom@0.1.0
  - @fyrqo/router@0.1.0
  - @fyrqo/server@0.1.0
  - @fyrqo/store@0.1.0
