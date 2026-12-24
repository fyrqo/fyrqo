# fyrqo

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
