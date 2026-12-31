---
title: Rust backend
description: Publish typed endpoints from Rust, call Rust from TypeScript and compile portable server code to native Rust.
section: Deploy
order: 3
---

# Rust backend

`fyrqo build --runtime rust` turns the server side of your app into Rust and builds it with cargo. You need [Rust](https://rustup.rs) installed; nothing else changes in your code.

```bash
fyrqo build --runtime rust
./dist/server/app --port 8080          # --include /api serves the API alone
```

[`fyrqo dev --runtime rust`](/docs/cli#development-on-the-runtime-of-the-build) develops on it too.

Pages marked `prerender` are rendered by the binary at build time, the `prerender = { entries }` of dynamic ones included (the build reads them the same way for both runtimes). The binary serves static files, compression (when the `compression()` plugin is listed), health checks, graceful shutdown and the rest of the [server options](/docs/config), like the TS server.

## Portable TS

The TypeScript runtime accepts server-side packages and unrestricted TypeScript by default. For an app that must work on both runtimes, set `portable: true` to check translation in development and production. With it, all server code has to compile. A Rust build may keep the rest as JavaScript ([npm packages](#npm-packages)). Remove an explicit `portable: false` before selecting Rust.

A written `any` in code that is compiled to Rust is a warning with its file, line and column. Write the real type, or `unknown` and a check of the value.

Await each request or storage operation where you call it. Passing an opaque request context, saving an unresolved storage operation for later or exporting an unsupported policy fails compilation with a source location. Keep policy exports directly in their route module.

Module-level increments and pure assignments such as `recent = [...recent, item].slice(-50)`
or `counts = { ...counts, total: counts.total + 1 }` update one value atomically within the Rust
process. Read other inputs before the assignment. The compiler keeps callbacks and awaits out
of these updates. Use transactional storage for multi-step updates across requests or replicas.

At the top level of a module, imports, exports, types and declarations are portable. A statement there stops the build:
`PLANS.push(free)`, `setup()`, an assignment, a loop, `if (!KEY) throw …`. So does the import of a package that names
nothing (`import 'dotenv/config'`). JavaScript runs them when it loads the module, where the Rust build only makes the
constants. Give a constant its whole value where it is declared (`const PLANS = ALL.filter(…).map(…)` or
`const PLANS = makePlans()`). Put work to do once into `onStart` of `src/hooks.ts`, and code for the browser into
`onMount`. These may stay, as they are nothing a server has to do:

- a style sheet (`import './page.css'`), and a module of yours that is there for its constants (`import './setup'`): the
  same rules apply to its own top level
- a branch only browsers take (`if (typeof window !== 'undefined') { … }`, `typeof window !== 'undefined' && setup()`),
  or only `fyrqo dev` (`if (import.meta.env.DEV) …`, `if (process.env.NODE_ENV !== 'production') …`,
  `if (import.meta.hot) …`)
- a line for the log that calls no function of yours (`console.log('loaded', PLANS.length)`): the Rust server leaves it out
- in a file with an island, and in a file that only such files import, what concerns packages alone
  (`import 'chart.js/auto'`, `Chart.register(BarController)`)

The constants and `let`s of a module are made once, in order, when a request first uses the module, after those of the
modules it imports. They stay from then on, as in JavaScript: `const STARTED = Date.now()` is one time, and an object in a
constant is the same object wherever it is read (`PLANS.indexOf(PLANS.find(…))` finds it). When one can't be made,
everyone who uses the module gets its error.

For portable JSON input use finite numbers, well-formed Unicode strings and fewer than 128 levels of nesting. A malformed JSON body should carry the JSON content type so either server can return a 400 on decoding. For binary SQLite results use a stable projection such as `hex(column)`. The Rust WebSocket host enforces its message cap before allocating the full payload and closes oversized frames with code 1009. A frame accepted by the transport can still receive a 413 error from the channel.

The compiler translates the TypeScript you'd write in loaders, endpoints and components anyway. [What compiles to Rust](/docs/rust-rules) has every rule with an example and what the build says; these need more words:

- `const`/`let`, `if`, `for…of`, `for…in` over the names of an object, `[a, b] = [b, a]`, `for (let i = 0; …; i++)`, `while`, `do…while` (with `break`, `continue` and labels), `switch` (with fall-through and `break`), `try`/`catch`/`finally`, `throw error(…)`, `async`/`await`
- a call of an `async` function where something waits for it: `await load()`, `return load()`, `await Promise.all([load(), count()])`, `defer(load())`, `<Await value={load()}>`, a page that shows what it gives (`<p>{load()}</p>`, `{ids.map((id) => row(id))}`), or `ctx.defer(notify())` for work that goes on after the answer. A call that nothing waits for stops the build: `notify()` on a line of its own, `const user = load()`, `if (isBanned())`, or `return load()` in a `try`, whose `catch` would not hear of its error. JavaScript goes on without such a call, and the Rust server can't
- `error()`, `notFound()` and `redirect()`: thrown, returned (also as one side of `a ? b : c`), or in a variable that the function returns or throws. One written anywhere else (a constant of the module, a field, an argument, what a store's action returns) stops the build, because it would answer nothing. When a function of yours returns one, the function that called it ends with that answer too, whether it looks at the result or not, and no `catch` on the way gets it. On the TypeScript runtime the caller has to return or throw it. `throw error(403)` works the same on both, from any depth
- objects, arrays, destructuring, spread, template literals, `??`, and optional chaining: a `?.` that finds `null` or `undefined` ends the whole chain with `undefined`, so in `city?.trim().toLowerCase() ?? 'all'` nothing after it runs, its arguments included. `?.()` stops the build: every function portable code can call exists
- a value that is not there: a member of `null` or `undefined` (`user.name`, `user.tags.map(…)`, `const { name } = user`) throws a `TypeError`, and so does a method the value does not have. The request ends with a 500, or your `catch` gets the error. Write `user?.name` where `user` may be missing
- iteration over arrays and strings: `for…of`, `[...value]` and `const [a, b] = value` read an array by item and a string by code point, as in JavaScript, and `xs.keys()`, `xs.values()` and `xs.entries()` work on arrays. These three give iterators, so they are portable in those places only: `[...xs.keys()]` makes an array of one. So do a `Map`, a `Set` and a `URLSearchParams`. Nothing else is iterable in compiled code: an object literal or a `FormData` in one of those places stops the build, and a value that turns out not to be an array or a string when the code runs throws, as it does in JavaScript
- `Map` and `Set`, in the function that makes them: `new Map(pairs)`, `new Set(list)`, `size`, `get`, `has`, `set`, `add`, `delete`, `clear`, `forEach`, and `keys()`, `values()` and `entries()` where something reads them. `rows.filter((row) => !seen.has(row.id) && seen.add(row.id))`, `rows.reduce((all, row) => all.set(row.id, row), new Map())`, `new Map().set(id, row)` and groups that grow, `byKind.get(kind)!.push(row)`, work as well. They change in place, so nothing hands them on: give `[...seen]` to a function, a component or an answer. One at the top of a module (`const LABELS = new Map([['de', 'Preis']])`) is there to be read. A function that changes it stays JavaScript, and so does all that reads it
- regular expressions, where they stand or as a `const`: `/^\d+$/.test(id)`, `text.replace(/\s+/g, '-')`, `match`, `matchAll` (in `for…of` or `[...text.matchAll(re)].map(…)`), `replaceAll`, `search`, `split`, and `exec` without the flag `g`. The flags are `g`, `i`, `s`, `u`, and `m` in one without `^` and `$`. A replacement can be a text (`$1`, `$<name>`, `$&`) or a function that is written there. They give what JavaScript gives. The time for one match grows only with the length of the text, so no text can make the server hang, as it can with `/^(a+)+$/` in JavaScript. The server of an app that has one is about 1 MB larger. `new RegExp()` takes texts that are written there too. A few stop the build:
  - `(?=…)`, `(?!…)`, `(?<=…)`, `(?<!…)` and `\1`, a part that repeats and may be empty (`(a*)*`), and a group that repeats and that not every round has (`(?:(a)|b)+`)
  - one that can end in the middle of an emoji where you use what it finds. Without the flag `u`, JavaScript counts an emoji as two characters, so `text.match(/^.{1,20}/)` can give half of one. Write `/^.{1,20}/u`. `/^.{1,20}$/.test(text)` works as it is
  - what `match` gives without the flag `g`, handed on as a whole. Read `found[1]`, `found.groups?.year`, `found.index` or `const [, year] = found ?? []`, or ask `if (found)`
  - `test` and `exec` of a `const` with the flag `g`, which remembers where it stopped. Leave out the `g`
- array callbacks: `map`, `filter`, `find`, `findIndex`, `findLast`, `some`, `every`, `reduce`, `reduceRight`, `flatMap`, `forEach`. The function is written there or passed by its name: `rows.map(line)`, `list.filter(Boolean)`, `sizes.map(Math.round)`
- arrays: `at`, `slice`, `concat`, `flat` (one level), `includes`, `indexOf`, `lastIndexOf`, `join`, `toReversed`, `toSorted`, `toSpliced`, `with`, `Array.from`, `new Array(n).fill(0)`, and `reverse` and `sort` on an array made in place (`[...xs].reverse()`). `sort` takes numbers of the items (`(a, b) => a.price - b.price || b.id - a.id`), texts (`(a, b) => (a.name < b.name ? -1 : 1)`), or no function at all. Its direction may be known only at run time: `(a, b) => (a.price - b.price) * (down ? -1 : 1)`. The comparison may have a name, `toSorted(byName)`, or stand in a table of the file, `toSorted(ways[by] ?? ways.name)`. Another one stops the build, as what JavaScript makes of one that is no order depends on the engine
- changes of an array or an object that is made in the same block and that nothing else has yet: `push`, `unshift`, `pop`, `shift`, `splice`, `sort` and `reverse` as statements of their own, `rows[0] = first`, `sums[kind] = 1`, `sums.all += 1`, `order.address.city = city`, `(byKind[kind] ??= []).push(row)` and `delete sums[kind]`. `const next = queue.shift()`, `const last = stack.pop()` and `const cut = list.splice(1, 2)` take items out, `const size = list.push(row)` is how many there are then, and `rows.reduce((all, row) => { all[row.id] = row; return all }, {})` fills an object. They happen in place, without a copy. A list has a value in every place: `rows[rows.length + 1] = row` is a `TypeError`, and so is `delete rows[0]`. Of an array or an object that something else has too, such as a parameter, they stop the build: everybody who holds it would see the change. Make a new one: `xs = [...xs, item]`, `xs.slice(1)`
- strings: `at`, `charAt`, `charCodeAt`, `codePointAt`, `String.fromCharCode`, `slice`, `substring`, `concat`, `includes`, `indexOf`, `lastIndexOf`, `split`, `trim`, `trimStart`, `trimEnd`, `replace`, `replaceAll`, `startsWith`, `endsWith`, `padStart`, `padEnd`, `repeat`, `toUpperCase`, `toLowerCase`; numbers: `toFixed`, `Math.round`/`floor`/…, `parseInt`, `parseFloat`; `toString` on all of them, with a base for a number (`n.toString(16)`). A power (`a ** b`, `Math.pow`) has the digits Node gives; on Bun the last one can be another
- the bit operators `&`, `|`, `^`, `~`, `<<`, `>>` and `>>>`, `Number.isInteger`, `isSafeInteger`, `isFinite` and `isNaN`, and `Object.keys`, `values`, `entries`, `fromEntries`, `groupBy`, `hasOwn` and `freeze`, `key in object`
- `structuredClone`, `atob`, `btoa`, `encodeURI`, `encodeURIComponent` and their opposites, `crypto.randomUUID()`, and `JSON.stringify(value, null, 2)`
- functions with a rest parameter, called by their name: `cx('row', isOpen && 'open', ...more)`, and tags of your own: `` sql`select ${id}` ``
- functions in an object at the top of a file, `const users = { limit: 20, find(id) { … } }`, also with `this` and in objects inside it. A function of the file may stand there by its name, `{ find, all: findAll }`. Call them, `users.find(id)`, pass one by its name, `ids.map(users.name)`, and read the values, `users.limit`. The object as a whole is no value: `Object.values(users)` stays JavaScript or stops the build
- functions in a table, `const ops = { add: (a, b) => a + b, half }`, called by a name that is known only when the request comes: `ops[op](4, 2)`, `(ops[op] ?? ops.add)(4, 2)`, `rows.map(show[as])`, or `const run = ops[op]` with `if (!run) return …`. And functions in a list, alone or in objects: `steps.reduce((n, step) => step(n), 1)`, `rules.filter((rule) => !rule.ok(row)).map((rule) => rule.name)`. The build writes a call of each and chooses between them, so code may only call them, and the table or list stays in its file and never changes
- a choice whose value nobody takes, as the `if` that it stands for: `open ? add(row) : skip(row)`, `row.open && out.push(row)`
- classes at the top of a file that are objects with functions: a constructor that sets the fields, also as `constructor(private readonly rows: Row[])`, and methods, getters and `static` methods that only read them. Call them where the code says the class: `new Orders(rows).total()`, a `const` with it, a parameter or a field with the type, `orders: Orders`. An instance as plain data, `json(orders)`, a class that extends another, one that changes itself, and `#` fields stay JavaScript
- your own classes of errors, also from another file: `class NotFound extends Error`, one that extends another of yours, and fields as parameters, `readonly id: string`. `throw new NotFound(id)`, `e instanceof NotFound` and `e.id` work as in JavaScript, and so do `e instanceof Error`, `RangeError`, `TypeError` and the others that JavaScript has, and `HttpError`. A class that JavaScript beside the program throws or asks for is known there only
- an `enum` whose values stand in the code, `Read = 1 << 0` too, with what JavaScript makes of it: `Level[0]`, `Object.values(Level)`
- `process.env.NAME`, the variable of the host, as `ctx.platform.env.NAME`
- `createHash` and `createHmac` of `node:crypto` for texts, with SHA-256 and SHA-512: `createHash('sha256').update(text).digest('hex')`, also as `base64` and `base64url`
- functions inside others: `const add = (n: number) => { total += n }`. The build writes their code where they are called, so they can't call themselves and aren't `async`. Only calling one is portable: it is no value that you hand on
- assignments that give a value: `while ((row = next()) !== null)`, `const id = last++`. Nothing beside them in the expression may read the variable
- functions that call themselves, directly or through others, `async` functions and components too. One that goes too deep is a `RangeError`: the request ends with a 500, or your `catch` gets the error, and the server goes on. How deep that is differs between the engines too: the Rust server has room for more than ten thousand calls of a small function, a Rust Worker for more than a thousand. Data can be nested as deep as you build it, but `JSON.parse` reads only what the stack has room for, and a value in the session, the payload of a job or an argument of a `rust:` function may be nested 100 levels deep
- the fields an object has of its own. JavaScript gives every value some members more, such as `toString`, `constructor` and `hasOwnProperty`. Reading one of them without calling it stops the build, and with a key only known when the code runs (`o[key]`) it is `undefined`. An object that has a field called `toString` or `valueOf` is `[object Object]` as text all the same, where JavaScript throws
- `split('')` stops the build: it gives the UTF-16 units of the text, and an emoji (any character outside the Basic Multilingual Plane) is two of them, halves a Rust string can't hold. Split into characters with `[...text]`. A separator only known when the code runs that turns out empty throws where JavaScript would give such a half. `text[0]`, `text.slice(0, 1)` and `{ ...text }` count in those units too: a half of an emoji is `�` there
- dates: `Date.now()`, `Date.UTC(…)`, and a `const` that holds `new Date()`, or `new Date(…)` of another date, a number or a text that stands in the code. It has `getTime()`, the `getUTC…()` and `setUTC…()` methods, `setTime()`, `toISOString()`, `end - start` and `start < end`. The date itself is no value: hand on its time or its text
- `new Date(value).toISOString()` and `new Date().toISOString()`. A number is milliseconds since the epoch. A string is read in the [ECMAScript date-time format](https://tc39.es/ecma262/#sec-date-time-string-format): `2026-12-12`, `2026-12`, `2026-12-12T09:45:30.000Z`, `2026-12-12T15:15:30+05:30`, years as `±YYYYYY` too. A date alone is UTC. A date-time without an offset (`2026-12-12T10:00`) is local time in JavaScript, and the Rust runtime does not know the server's time zone, so it throws there, as it does for text outside the format, which each JavaScript engine reads its own way; written as a literal, either one stops the build. An Invalid Date throws a RangeError on both runtimes. `new Date(year, month, …)` (local time again) stops the build
- with their optional arguments: `parseInt(s, radix)`, `split(sep, limit)`, `includes`/`indexOf`/`startsWith` from a position, `endsWith` up to one, `concat(a, b, …)`. An argument the Rust build can't pass on (the list of names in `JSON.stringify(v, ['id'])`, a callback's `thisArg`) is a compile error, never ignored
- JSX, components, `For`, `Show`, `Suspense`, `Await`, `ErrorBoundary`, `defer`
- `ctx.params`, `ctx.search`, `ctx.url`, `ctx.path`, `ctx.request.json()`, `text()` and `formData()`, cookies, headers, `ctx.kv`, `ctx.db`, `href()`. `ctx.url.searchParams.get(name)`, `ctx.request.headers.get(name)` and `await ctx.kv.get(key)` are `null` when there is nothing, as in JavaScript
- a URL: `ctx.url`, `conn.url` in a channel, and the `url` of a page, a layout, an error page and `head`. It has `href`, `origin`, `protocol`, `host`, `hostname`, `port`, `pathname`, `search` and `searchParams`, and `String(url)`, `` `${url}` `` and JSON give its address. Keep it in a variable, destructure it or pass it to a function of yours. `new URL(ctx.request.url)` is the same address. `hash`, `username`, `password` and the rest stop the build
- query parameters: `get`, `getAll`, `has`, `size`, `toString()`, `forEach`, `for (const [name, value] of ctx.url.searchParams)`, `Object.fromEntries(ctx.url.searchParams)` and `const { searchParams } = ctx.url`. `new URLSearchParams(from)` makes others, of a text, an object, pairs or other parameters, with `set`, `append` and `delete`: `` const next = new URLSearchParams(ctx.url.searchParams); next.set('page', '2'); return redirect(`/list?${next}`) ``. Those of an address are only read, because a change would change the address too. A function of yours takes some when its parameter says so: `(params: URLSearchParams) =>`. They are not kept in an object or given to `json()`: give `Object.fromEntries(params)`
- the hooks of `src/hooks.ts`, with what they get on the TypeScript runtime: `init({ env })`, `onStart` and `onStop` (`{ env, kv, db, files, kvs, dbs }`), `handleError({ error, ctx, status, where, job })`. `env` holds the environment variables, and on Workers the vars and secrets, not the bindings. Use a store where you need it (`await kv.set(…)`). A store can't be passed on, nor can `ctx` or the whole argument of `onStart`, `onStop` and `handleError`: pass on what you read from them
- a caught error, in `catch (e)` and in an `<ErrorBoundary>`: `e.name`, `e.message`, the `e.status` of an `error(404)`, and `String(e)`. `e.stack` and `e.cause` are `undefined`. Any other member stops the build, `e.code` too: the Rust runtime doesn't have the fields a package adds to its errors
- `head({ data, params, search, url, route, locals, locale })`. What depends on a cookie, the session or a header comes from the loader, through `data`
- a posted form, in a variable or as an argument of your function, whose type has to say so: `(form: FormData)`, `({ form }: { form: FormData })`. `form.get(name)` is the first value of that name, a string, or a file for a file field of a `multipart/form-data` form. Fields are read by name only: `form.email`, `{ ...form }`, `form.entries()` and `form.getAll(name)` stop the build. Name them in an answer too, `json({ email: form.get('email') })`: the JSON of a whole form is `{}` on Node and has the fields on Bun. A file has `name`, `type`, `size` and `lastModified`, and its contents are read as text with `await file.text()`. Its bytes stay in the request body, which [`server.limits.bodyBytes`](/docs/config) bounds; `arrayBuffer()`, `bytes()`, `stream()` and `instanceof File` stop the build
- stores (`defineStore`, `useStore`) with their signals, computeds, getters and synchronous actions, in every scope: see [stores on the Rust runtime](/docs/state-management#stores-on-the-rust-runtime)
- `console.log`, `info` and `debug`, which write a line to the standard output of the server, and `console.warn` and `error`, which write one to its standard error. A text is written as it is, with what `%s`, `%d`, `%i`, `%f`, `%j` and `%o` in the first one stand for, an object or a list as JSON, and an error as its name and message, in an object too. An argument that calls no function of yours may use what portable code lacks, such as `new Date()`: the line has the code of that argument in place of its value, and the build says so. The other methods of `console` print nothing
- constants of any size, and the import of a `.json` file (`import stock from './stock.json'`, `import { rows } from './stock.json'`): the values go into the program as data, which the server reads when it first needs them
- `fyrqo/fmt` (`date`, `number`, `plural`, `bytes`) and `route()` from `fyrqo/openapi`. `date` and `toTime` read a number, or text (trimmed) in one grammar on both runtimes: `YYYY-MM-DD`, optionally `T` or a space and `HH:mm`, `:ss` and a fraction, optionally `Z`, `±HH:mm` or `±HHmm`, in UTC unless an offset is given. Anything else is `Invalid Date`

Anything else is a compile error with a code frame and a way out. That includes a member that only the TypeScript runtime has, on a value Fyrqo gives you (`ctx`, `conn`, a URL, a hook's argument, an error, a D1 result): the build stops, so your code never reads `undefined` there. A function of your own that takes a URL can use the same members. The compiler can't check them there, and `searchParams` without `.get(name)` throws when it runs.

```text
src/routes/+page.tsx:4:10: `new Intl.NumberFormat()` is not portable: `number()` and `date()` of `fyrqo/fmt` give the same text on both runtimes.
>    4 |   return new Intl.NumberFormat('de').format(total)
       |          ^
```

### Islands

An island may use everything a browser has: its handlers, its effects and what it does in `onMount` stay JavaScript. The
server renders it too, for the first HTML, and there the rules above hold. When the code that makes its HTML breaks one of
them, the build goes on, and the Rust server sends the island without its HTML: the browser renders it when it starts, so
until then, and for a visitor or a crawler without JavaScript, its place is empty. The build names each such island, with
the line and what to write instead:

```text
rust: island rendered in the browser only: src/components/Table.tsx#Table: src/components/Table.tsx:4:32: `.sort()` changes the array itself, for everybody who holds it, which the Rust build does not do. Call it on a copy: `[...xs].sort()`.
```

`fyrqo build` of an app on the TypeScript runtime prints the same lines with `portable: true`. What is met most often:

| In the island's HTML | Write |
| --- | --- |
| `rows.sort(…)` of a list from outside | `rows.toSorted(…)`, or `[...rows].sort(…)` |
| `n.toLocaleString()`, `new Intl.NumberFormat(…)`, `new Date()` | `number()` and `date()` of `fyrqo/fmt`, and a time from the loader |
| `{label(row)}`, where `label` is made in the component | `label` at the top level of the file, or a `computed` |
| `const save = debounce(send, 200)` | The call in the attribute: `onInput={debounce(send, 200)}` |

A function that an island uses from the top level of a file, its own or another of your app, follows the rules above in any
case. When Rust can't compile it, such as a `debounce` that you wrote, the build stops there: declare it inside the
component, or take it from a package.

## Outbound HTTP

`fetch` in a loader, an action, an endpoint or a hook works on both runtimes, as the [Fetch standard](https://fetch.spec.whatwg.org/) describes it for servers (WinterTC's server profile, which Bun, Node, Deno and Workers follow): redirects are followed, there is no cookie jar and no CORS, a body is read once, and the call ends with its `signal`. A call is sent once: nothing retries it, on either runtime. A visitor who goes away aborts `ctx.request.signal` (on Bun, Node and the Rust server), and with it each call made with that signal.

```tsx title="src/routes/blog/[slug]/+page.tsx"
import type { PageProps } from 'fyrqo'
import { error, type RequestContext } from 'fyrqo/server'

export async function loader(ctx: RequestContext<'/blog/[slug]'>) {
  const slug = encodeURIComponent(ctx.params.slug)
  const res = await fetch(`${ctx.platform.env.CMS_URL}/posts/${slug}`, {
    headers: { authorization: `Bearer ${ctx.platform.env.CMS_TOKEN}` },
    signal: ctx.request.signal,
  })
  if (!res.ok) throw error(res.status === 404 ? 404 : 502)
  return { post: await res.json() }
}

export default ({ data }: PageProps<'/blog/[slug]'>) => <h1>{data.post.title}</h1>
```

A route parameter is decoded, so it can hold `/`, `..` or `?`. `encodeURIComponent` keeps it one part of the address.
An address with a user name or a password in it (`https://user:secret@host`) is a `TypeError`, as the standard says: send
them in an `authorization` header.

`ctx.platform.env` holds the server's environment on both runtimes.
[Name the variables you read](/docs/server-and-browser-code#environment-variables) once, so that they are typed.

What compiles to Rust:

- **the call:** `await fetch(url, { method, headers, body, signal })`, the options an object literal, `headers` one too, `body` text (`JSON.stringify(data)`, a string). `signal` is the request's (`ctx.request.signal`: the call ends when the visitor goes away), a job's (`ctx.signal`: it ends when the job's time is up) or `AbortSignal.timeout(ms)`.
- **the response:** `ok`, `status`, `statusText`, `headers.get(name)` (every value of the name, joined with `, `), `await res.text()` and `await res.json()`.
- **several at once:** `const [a, b] = await Promise.all([fetch(x), fetch(y)])` sends them together. `Promise.all` takes any awaited calls written in the array (`ctx.kv.get(k)`, an async function of yours).

Anything else does not compile. An endpoint, a loader or an action with it [stays JavaScript](#npm-packages) where that is possible; elsewhere the build stops and says what to write instead. That is so for a `Request` or `URL` object, `FormData` and binary bodies, a `Headers` object, any other option (`redirect: 'manual'`, `cache`, `integrity`, `proxy`), `res.body`, `arrayBuffer()`, `blob()`, `clone()`, `.then()` on the call. Binary bodies and the other cases go through a [`rust:` function](#calling-rust-from-ts). An island's `fetch` runs in the browser and is not affected.

**Limits.** Every call has the limits of [`server.fetch`](/docs/config), on both runtimes, with the same errors:

| Option | Default | What it bounds |
| --- | --- | --- |
| `timeoutMs` | 10 000 | the whole call, redirects and reading the body included: a `TimeoutError` |
| `responseBytes` | 5 MB | what `text()` and `json()` read, counted after decompression |
| `redirects` | 5 | redirects followed |
| `connectionsPerHost` | 0, no limit | calls to one origin waiting for an answer; the next ones wait their turn, inside their timeout. Set it to protect a server that takes only so many |
| `idlePerHost`, `idleMs` | all, 90 s | idle connections the Rust server keeps for reuse (Bun, Node and Deno keep their own pools) |
| `allow` | any host | hosts calls may reach: `api.example.com`, `localhost:8080`, `*.example.com`. Each redirect is checked too |

A refused connection or a TLS failure is `TypeError: fetch failed`, its reason in `cause`; a limit is a `TypeError` that names the option. On a redirect to another origin `Authorization`, `Proxy-Authorization` and `Cookie` are dropped. A call to a private or loopback address is not refused: use [`fetchPublic`](#addresses-that-a-visitor-typed) for an address that a visitor typed, and set `allow` when you know the hosts.

### Addresses that a visitor typed

A link to preview, a feed to read, a webhook to call: such an address can lead into your own network, where a database, an admin page or the cloud's metadata service answers without a password. `fetchPublic` from `fyrqo/server` is `fetch` for these. It reaches public addresses only:

```ts title="src/routes/api/preview/+server.ts"
import { error, fetchPublic, json, type RequestContext } from 'fyrqo/server'

export async function GET(ctx: RequestContext) {
  const res = await fetchPublic(ctx.url.searchParams.get('url') ?? '', {
    signal: ctx.request.signal,
  })
  if (!res.ok) throw error(502, 'That page did not answer')
  return json({ type: res.headers.get('content-type'), size: (await res.text()).length })
}
```

- **What is refused:** every private, loopback, link-local, shared, multicast and reserved address, IPv4 and IPv6, however it is written (`http://2130706433/`), `localhost`, and the metadata services of the clouds, also Azure's `168.63.129.16`, which is a public address by its number. A name is refused when any one of its addresses is. A refusal is a `TypeError`.
- **The connection goes to the address that was checked.** The name is looked up once, so it can't lead elsewhere a moment later. The certificate and the `Host` header are still for the name.
- **Each redirect is checked the same way**, and drops credentials as `fetch` does.
- **Port 0** is refused too, as the Fetch standard says: no server can listen on it. The error is `fetch failed`, as for an answer that is none (a 101, which switches to another protocol).
- **The limits** of `server.fetch` hold, `allow` too. It compiles to Rust in the same forms as `fetch`.
- **The options** are `method`, `headers`, `body`, `redirect`, `signal` and `integrity`. One that says where to connect (`proxy`, `dispatcher`, `unix`) is a `TypeError`, a `Request` object is not taken, and a `Host` header of yours is dropped.

What to know before you rely on it:

- **No proxy is used**, also when `HTTPS_PROXY` is set. A server that reaches the internet only through a proxy can't use `fetchPublic`: let the proxy refuse private addresses, and call `fetch`.
- **It can't know your network.** A machine of yours with a public address, or behind a NAT64 prefix of your own, is public to it. Keep a firewall for those.
- **On Cloudflare Workers** an address in the URL is checked, and the name is left to Cloudflare, whose Workers have no private network to reach. `wrangler dev` runs on your machine, and there a name can lead into your network.
- **Hosts that refuse every call:** Vercel's Edge runtime, and Deno before 2.9. They have no way to connect to an address that was checked.
- **It is slower than `fetch`** to the same host again and again: on Bun, Node and Deno each request opens a connection of its own.
- **A streamed body is read whole** into memory there before it is sent, within `timeoutMs`.
- The error names the host. Don't show it to visitors, or they learn which names exist in your network.

In tests, `mockFetch` answers for it too. The address in the URL is still checked. In Rust code, call `fyrqo::fetch::fetch_public`. A host of your own implements `Platform::fetch_public`; until then every call is refused.

### How calls are sent

**Throughput.** The Rust server has one client per process, shared by every request: connections are kept per origin and reused, so a call to an API the app called a moment ago skips the TCP and TLS handshakes, and HTTP/2 is used where the other side offers it (ALPN), so calls to one origin share a connection. Certificates are checked against Mozilla's root store, bundled, so a binary in a scratch container works the same. On Cloudflare the Worker sends through `worker::Fetch`, Cloudflare's own client (`connectionsPerHost` and the pool settings don't apply there). `fyrqo build` puts the client in the binary only when the app calls `fetch`.

In the TS runtime the call is the platform's `fetch` with these limits added: the build points the free `fetch` of your server modules at it. Tests that replace the global (`mockFetch` from `fyrqo/test`) still answer.

**Options.** On the TS runtime each option does what it does with the platform's own `fetch`: the standard ones, and those a host adds (`proxy`, `tls` and `unix` on Bun, `dispatcher` on Node, `cf` on Cloudflare). They go to every request of the call, the redirects too.

- `redirect: 'manual'` sends one request and gives you its answer: a redirect with its `Location` and `Set-Cookie`. `redirect: 'error'` makes a redirect fail the call.
- `integrity` reads the whole body first, within `responseBytes`, and fails the call when the hash does not match. This works on Bun too, whose own `fetch` ignores the option.
- An option that a host's `fetch` ignores does nothing here either: Bun has no HTTP cache, so `cache` changes nothing there. One that it refuses throws: Cloudflare refuses `integrity`, and `redirect: 'error'` without the `fetch_redirect_error` compatibility flag.
- A 307 or 308 sends the body again. That works for a body you pass as a value (text, a form, bytes). It fails the call for a stream and for the body of a `Request`, which can be read once.
- Give `dispatcher` to `fetch` itself, not to a `Request`. Node lets nobody read it back from a `Request`, so after a redirect the next request goes without it.

An app that loads any address a visitor types (a link preview) can't list its hosts in `allow`. A check of the address alone is not enough: a public name can point to a private address, and so can a redirect. Send these calls through a proxy that refuses private addresses (`proxy` on Bun, `dispatcher` on Node).

## Rust-first endpoints

Add an HTTP endpoint in your backend crate with `#[fyrqo::api]`. A public function with this
attribute becomes reachable over HTTP. Keep private helpers as ordinary functions and use
`#[fyrqo::export]` for functions only your server code should call.

```rust title="server/src/lib.rs"
#[derive(serde::Deserialize, serde::Serialize, fyrqo::Data)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub item_id: u32,
    pub label: Option<String>,
}

#[fyrqo::api(GET, "/items/[id]")]
pub fn item(id: u32, detail: Option<bool>) -> Item {
    Item { item_id: id, label: detail.unwrap_or(false).then(|| format!("Item {id}")) }
}

#[fyrqo::api(PUT, "/items/[id]")]
pub async fn replace(id: u32, body: Item) -> Item {
    Item { item_id: id, ..body }
}
```

Use the same release of `fyrqo` in Cargo and npm. With `serde`'s `derive` feature enabled,
run `fyrqo sync` for typed clients, `fyrqo routes` to check what will be served and `fyrqo dev`
to try `GET /items/7?detail=true`. It returns `{"itemId":7,"label":"Item 7"}`. An invalid ID
or boolean returns 400 before the function runs. Run `fyrqo build --runtime rust` for a native binary.
A function has one such attribute. For a second address write a second function, which can call the first.

| Declaration | HTTP contract |
| --- | --- |
| `GET`, `POST`, `PUT`, `PATCH`, `DELETE` or `OPTIONS` | A literal absolute path with static segments and required `[name]` parameters. It can name a [route group](#the-layouts-of-an-endpoint). Give each method and path one owner. |
| Parameter matching `[name]` | Required path value. Use `String`, `&str`, `bool`, `f32`, `f64`, or a signed or unsigned 8, 16, 32 or 64-bit integer. Use strings for IDs beyond JavaScript's safe integer range. `usize` and `isize` inputs use portable 32-bit bounds. |
| `body` on POST, PUT or PATCH | JSON payload. Supports the scalar types above, `Vec<T>`, `Option<T>` and public named structs in the same crate. Use public fields or derive `fyrqo::Data`. Of serde, `rename`, `rename_all`, `default`, `skip`, `skip_serializing_if` and `deny_unknown_fields` are supported; the build stops at others, such as `alias`, `flatten` or an `impl Deserialize`. A body can leave out an `Option<T>` and a field with `default`. |
| Other parameters | Scalar query values. `Option<T>` makes one optional. |
| A leading `ctx: &fyrqo::Ctx` | [The request](#the-request-of-an-endpoint) that the function answers. |
| Return type | JSON with status 200, using the body types above. A unit result maps to `null`. The client gets every field, unless it has `skip_serializing_if`. An `Err` can be [an answer](#the-request-of-an-endpoint). Any other is a 500, and its text is [for the log](#errors-of-a-rust-function). |
| `status = 201` after the path | The status of a success, 200 to 204, also in the OpenAPI document and the types of the client. With 204 the function gives nothing, `()`. |

Use the attribute on a public, non-generic function in `backend.crate` or a
workspace member under it. One in any other crate is not served, and the build says so.
Function names must be unique per crate. Each named app selects its own crate. `api.base`, `backend.routes`, [layouts](#the-layouts-of-an-endpoint), hooks, plugins and
[OpenAPI validation](/docs/openapi) work as for `+server.ts`. Apply authentication there.
Write a `+server.ts` calling a Rust export for recursive types, flattened structs, custom
serialization or an answer that is not JSON. A route can have several Rust methods
or one `+server.ts` module. Mixing the two at one URL is a build error.

### The request of an endpoint

Take `ctx: &fyrqo::Ctx` first, and the function has the request it answers. Give a `Result` with `fyrqo::Error`, and
its `Err` can be the answer:

```rust title="server/src/lib.rs"
use fyrqo::{Ctx, Result, Value};

#[derive(serde::Deserialize, serde::Serialize)]
pub struct Order {
    pub item: String,
}

#[fyrqo::api(POST, "/orders", status = 201)]
pub async fn order(ctx: &Ctx, body: Order) -> Result<Order> {
    // From a `before` hook, or `ctx.session_get("user")?` with the `sessions()` plugin.
    let user = ctx.local("user").get("id");
    if user.is_nullish() {
        return Err(fyrqo::redirect("/login", 303));
    }
    if body.item.is_empty() {
        return Err(fyrqo::error(422, "Which item?"));
    }
    ctx.set_header("location", "/orders/1");
    ctx.audit("order.made", Value::object([("item", Value::str(body.item.as_str()))]));
    Ok(body)
}
```

- `fyrqo::error(404, "No such item")` and `fyrqo::redirect("/login", 303)` do what
  [`error()` and `redirect()`](/docs/error-handling) do in TypeScript, by the same rules. The visitor sees the text of
  an `error()`. `fyrqo::Error::Response(…)` answers with any response.
- Every other error stays a 500 whose text is [for the log](#errors-of-a-rust-function): `fyrqo::other("…")`, what `?`
  makes of an error of another type, and the `Err` of a function whose error is not `fyrqo::Error`.
- The headers, cookies, session values, `ctx.locals` and audit events that the function sets are the request's, also
  when it ends with an `Err`. `ctx.revalidate_tag("news")` and `ctx.revalidate_path("/news")` drop cached pages. An answer made from a cookie or the session is `private`, as in TypeScript.
- `ctx.session_regenerate_with(…)`, `ctx.session_destroy_with(…)` and `ctx.end_sessions("7")` take what
  [`regenerate`, `destroy` and `endSessions`](/docs/sessions) take, so a Rust endpoint can end a person's other sessions too.

On the Rust server, `ctx` is the request itself. Behind the TypeScript server (also in `fyrqo dev`, until the Rust server is ready), the crate
is an addon or a Wasm module, and the request is copied to it. Some things do not cross. What the function
cannot read is an error that says so in the log and answers with a 500, never an empty value:

| Not there behind the TypeScript server | Do this |
| --- | --- |
| A value on `ctx.locals`, or of a plugin's `derive`, that JSON has no form for: a function, a `Map`, an object of a class. (One with a `toJSON`, such as a `Date`, crosses as what that gives.) | Put what the function needs on `ctx.locals` as plain data, in a `before` hook. |
| `ctx.kv`, `ctx.db`, `ctx.files`, `ctx.jobs`, `ctx.channel(…)`: they are JavaScript there | Read in a `before` hook, or call an `#[fyrqo::export]` function from a `+server.ts`. |
| The body as `ctx.text()` or `ctx.json()` | Take the argument `body`. |
| A cookie that the function set, for `ctx.cookies.get()` of TypeScript that runs later in the request, such as an `after` hook. The visitor gets the cookie. | Put the value on `ctx.locals` too. |
| The new `ctx.session_id()` after `session_regenerate()` or `session_destroy()` | Read it in the next request. |

What a Rust hook keeps for itself on `ctx.extensions` is there on the Rust server only: use `ctx.locals`. On Cloudflare
and Vercel's Edge runtime, a function that panics there loses the headers and cookies it had set.

TypeScript can still call such a function with `import { order } from 'rust:server'`. It then has no request, like an
export.

### The layouts of an endpoint

An endpoint belongs to the deepest folder of `src/routes` whose URL its path begins with, as if its `+server.ts` were
there. The layouts of that folder cover it: their [`guard`](/docs/sessions#guards),
[`rules`](/docs/routing#route-rules), `before`, `after` and `docs`. `fyrqo routes` lists the layouts of each endpoint.
Check there that a private endpoint is under its guard.

```ts title="src/routes/orgs/[orgId]/+layout.ts"
import type { RequestContext } from 'fyrqo/server'

export const guard = (ctx: RequestContext<{ orgId: string }>) =>
  ctx.session.get('org') === ctx.params.orgId
```

```rust title="server/src/lib.rs"
// Under that guard. The URL is /orgs/acme/members.
#[fyrqo::api(GET, "/orgs/[org_id]/members")]
pub fn members(org_id: String) -> Vec<String> {
    vec![format!("ann@{org_id}.example")]
}
```

| Path | In `src/routes` | Covered by |
| --- | --- | --- |
| `/orgs/[org_id]/members` | `orgs/[orgId]/+layout.ts` | The root layout and the one of `orgs/[orgId]` |
| `/dash/stats` | `(app)/+layout.ts`, `(app)/dash/+page.tsx` | The root layout and the one of `(app)` |
| `/health` | `(app)/+layout.ts` | The root layout only. No folder in `(app)` has this URL |
| `/(app)/health` | `(app)/+layout.ts` | The root layout and the one of `(app)`, which the path names |
| `/users/search` | `users/[id]/+layout.ts` | The root layout only. A fixed segment is not in the folder of a parameter |

- **Parameters** have the names of the folder where the two paths meet. The endpoint above is `/orgs/[orgId]/members`
  in the typed client, in the OpenAPI document and as `ctx.route.id`. Hooks in `src/hooks.ts`, plugins and Rust hooks
  see these names too, so they read the parameter `orgId`. The function keeps its own argument, `org_id`.
- **The same name twice** keeps an endpoint out of a folder. `/orgs/[org_id]/members/[id]` is not in `orgs/[id]`, since
  its route would have two parameters called `id`. To be in that folder, give the last one another name: `[member_id]`.
- **A page and an endpoint** at one URL are one route, in the page's folder. `POST /` is in `(site)` when the page of
  `/` is `(site)/+page.tsx`.
- **Route groups** are not in the URL, so a path need not name one. Two groups can have the same URL: `(app)/dash` and
  `(admin)/dash`. Write the group you mean into the path: `#[fyrqo::api(GET, "/(app)/dash/stats")]`. The URL stays
  `/dash/stats`.
- **`[[name]]` and `[...name]` folders** cannot hold a Rust endpoint. A `+server.ts` can be in any folder: write it in
  the one you mean and call the function from it as an `#[fyrqo::export]`.

#### Layouts that do not cover it

Another folder can match the URL too and have a layout that the endpoint does not get. That is a folder in another
group, a `[[name]]` or `[...name]` folder such as `(site)/[...slug]` for the pages of a site, or one that would give the
route the same parameter name twice. The build says so:

- It stops when that layout has a `guard` or a `before` hook, because an access check could be missing.
- It goes on with a warning when the layout has only `rules`, `after` or `docs`.

`fyrqo dev`, `check` and `routes` say the same. The message names the endpoint, the layout and what to write. For
endpoints that need nothing of the site's layouts, make a route group once and name it in their paths:

```ts title="src/routes/(api)/+layout.ts"
export {}
```

```rust title="server/src/lib.rs"
// The URL is /api/items.
#[fyrqo::api(GET, "/(api)/api/items")]
pub fn items() -> Vec<String> {
    vec!["pen".into(), "ink".into()]
}
```

What should cover all of them, such as a guard, goes into that `+layout.ts`.

A layout that only renders pages does not count, and an `export *` counts as a guard. An endpoint that
`backend.routes` leaves out is not checked.

## Calling Rust from TS

Put Rust in a crate under `server/` (`backend.crate`) and mark functions with `#[fyrqo::export]`:

```rust title="server/src/lib.rs"
#[fyrqo::export]
pub fn slugify(title: &str) -> String {
    title.to_lowercase().split_whitespace().collect::<Vec<_>>().join("-") // or any crate you like
}

#[derive(serde::Serialize, fyrqo::Data)]
pub struct Stats { pub words: u32 }

#[fyrqo::export]
pub async fn stats(text: String) -> Result<Stats, String> {
    let words = text.split_whitespace().count();
    let words = u32::try_from(words).map_err(|e| e.to_string())?; // Err becomes a thrown error
    Ok(Stats { words })
}
```

```ts title="src/routes/api/slug/+server.ts"
import { json, type RequestContext } from 'fyrqo/server'
import { slugify } from 'rust:server' // the crate's name

export const GET = async (ctx: RequestContext) =>
  json({ slug: await slugify(ctx.url.searchParams.get('t') ?? '') })
```

Types for `rust:` imports are generated (`fyrqo sync` writes `.fyrqo/types/rust.d.ts`). The same call runs as:

| Where | How |
| --- | --- |
| `fyrqo dev`, TS runtime on Bun/Node/Deno | a Node-API addon, rebuilt when `.rs` files change |
| TS runtime on Cloudflare/Vercel Edge | a [Wasm build](#as-webassembly) of the crate |
| Rust runtime | a direct function call |

By host, and by the [system of the server](/docs/deployment#build-for-another-system). "Not tried yet": it can work, but nobody has built it there and called a function. Netlify, AWS Lambda, Cloudflare and Vercel were tried with the runtime of the host on a Linux machine, not in an account there. The machine that builds may have no newer glibc than the host ([the message](/docs/containers#rust) is `GLIBC_… not found`).

<!-- languages:start (generated by scripts/gen-languages.ts) -->

| Host | How the functions run |
| --- | --- |
| Bun | In the process of the server |
| Node | In the process of the server |
| Deno | In the process of the server |
| Rust server | In the process of the server (compiled into the server) |
| Netlify | In the process of the server |
| AWS Lambda | In the process of the server |
| Cloudflare | WebAssembly |
| Rust Worker on Cloudflare | WebAssembly (compiled into the Worker) |
| Vercel | WebAssembly |
| Static pages | In the process of the server (while the pages are made) |
| Tauri app with its server code in Rust | In the process of the server (compiled into the app; not tried yet) |
| Host of another adapter | In the process of the server (not tried yet) |
| Edge host of another adapter | WebAssembly (not tried yet) |
| Browser | No: The functions of your crates run on the server. |

| System of the server | Native form |
| --- | --- |
| `linux-x64` | Yes |
| `linux-arm64` | Yes |
| `linux-x64-musl` | Yes |
| `linux-arm64-musl` | Yes |
| `macos-x64` | Yes |
| `macos-arm64` | Yes |
| `windows-x64` | Yes |
| `windows-arm64` | Yes |

<!-- languages:end -->

**What an argument can be.** Arguments go to Rust as JSON. One that JSON has no form for is a `TypeError` that names it, wherever the call runs: a `Map`, a `Set`, a `File`, an `Error`, a function, `NaN` or `Infinity`, also inside an object or an array. Pass plain data: `[...map]`, `await file.text()`, `Number.isFinite(n) ? n : null`. As in `JSON.stringify`, a `Date` arrives as text, and a member that is `undefined` or a function is left out.

**What the build finds.** Fyrqo reads the source of `backend.crate`, of its workspace members and of every crate these use by `path`: `lib.rs` and every `.rs` file beside and below it. It finds an attribute by its path (`#[fyrqo::export]`), by a name you import (`use fyrqo::api;`) and in a `#[cfg_attr(…)]`, whatever other attributes, comments and texts are around it. What cargo leaves out of a build is left out here too: what is only for tests, for another system (`#[cfg(not(target_arch = "wasm32"))]`) or for a feature that is off. A feature is on when it is one of the crate's `default` features, or when another crate of the app asks for it. When the build cannot use what an attribute stands on, such as an endpoint that is not `pub` or a function in the body of a `macro_rules!` macro, it stops with the file and the line.

While cargo compiles the crate, each attribute checks that the build found its function. One in an `include!` file, or under another name for the `fyrqo` crate, stops the build at its line, so no endpoint, hook or export is missing without a word.

A crate from crates.io or Git is not read: write a function in your own crate that calls it. The endpoints of a crate outside `backend.crate` [are not served](#rust-first-endpoints), and the build names them.

**Platform access.** An export may take `ctx: &fyrqo::Ctx` first; it is not an argument from TS. It carries the platform of the current request (not the request itself: pass what you need as arguments), so on the Rust runtime on Cloudflare a function reaches the Worker's bindings:

```rust title="server/src/lib.rs"
#[cfg(target_arch = "wasm32")]
fyrqo_worker::bindings!(); // typed accessors from wrangler.jsonc, written by fyrqo sync

#[fyrqo::export]
pub async fn visits(ctx: &fyrqo::Ctx, page: String) -> Result<u32, String> {
    #[cfg(target_arch = "wasm32")]
    {
        use fyrqo_worker::CloudflarePlatform;
        if let Some(env) = ctx.platform.cloudflare() {
            let kv = Bindings(env).kv().map_err(|e| e.to_string())?;
            let count = kv.get(&page).text().await.map_err(|e| e.to_string())?;
            return Ok(count.and_then(|n| n.parse().ok()).unwrap_or(0));
        }
    }
    Ok(0)
}
```

`fyrqo_worker::bindings!()` includes `.fyrqo/rust/bindings.rs` (one method per binding, typed by kind; your crate is never edited), and needs `fyrqo-worker` as a `wasm32` dependency of the crate. `ctx.platform.cloudflare()` is `None` everywhere else, including the TS runtime's addon and Wasm builds, where `ctx` has no host bindings.

Wherever a function runs, `ctx.platform` has `env(name)` for the environment, `now_ms()` for the time, `sleep(ms).await`, and `wait_until(work)` for work that goes on after the answer. A server that is told to stop finishes that work first. Two things differ where the TypeScript runtime calls the crate [as WebAssembly](#as-webassembly): there is no environment, and nothing to wait for.

On the Rust runtime `ctx.platform` also tells what the host knows of the visitor: `client_address()`, `country()`, `tls_peer()`, `request_id()` and `trace_id()`. They are those of the request the function was called for (in a channel's handlers, the one that opened the connection), also after an `.await` and in work you hand to `ctx.platform.wait_until`. All five are `None` where there is no visitor: in a job, in `init` and `onStart`, in your own cron and queue handlers on Cloudflare, in a copy cached for everyone (`revalidate`), in the Durable Object of a channel on Cloudflare, and in a task or thread you start yourself (`tokio::spawn`). The host's environment and bindings are there all the same. On Cloudflare, `init`, `onStart` and these handlers can also leave work to `ctx.platform.wait_until`: it finishes after they return. Read what your own task needs of the visitor before you start it.

**Slow functions.** Write a function that computes for long, or that waits for a file, without `async`: other requests go on meanwhile, on both runtimes. In an `async` function give that part to `tokio::task::spawn_blocking`, or it holds up the requests of its thread.

`fyrqo add crate:argon2` adds a crate (creating `server/` if needed). For an npm package on the server of a portable app, `fyrqo add` suggests a Rust equivalent, and `runtime({ ts, rust })` pairs the two per function.

### npm packages

Server code may call an npm package on the Rust runtime too. The package stays JavaScript, and so does as little of your
code as gives the same result. The rest of the file is compiled:

```tsx title="src/routes/posts/[slug]/+page.tsx"
import type { PageProps, RequestContext } from 'fyrqo'
import { notFound } from 'fyrqo/server'
import { marked } from 'marked'
import { getPost } from '../../../lib/posts.ts'

export const loader = async ({ params }: RequestContext<'/posts/[slug]'>) => {
  const post = await getPost(params.slug) // compiled
  if (!post) throw notFound()
  return { title: post.title, note: await marked.parse(post.excerpt) } // `marked.parse(…)` stays JavaScript
}

export default function PostPage({ data }: PageProps<'/posts/[slug]'>) {
  return (
    <article>
      <h1>{data.title}</h1>
      <div innerHTML={data.note} />
    </article>
  )
}
```

`fyrqo build --runtime rust` lists each piece that stays, with its place and its reason:

```txt
rust: 1 piece of code can't be compiled and stays JavaScript, which Bun runs beside the server:
rust:   src/routes/posts/[slug]/+page.tsx:9 await marked.parse(post.excerpt): `marked` comes from "marked".
```

The code goes into `dist/server/beside.js`. The server starts it with Bun, waits until it is ready, and starts it again
if it ends. The two talk over a socket that only the user of the server can open. Each piece takes and gives plain data:
text, numbers, booleans, `null`, `undefined`, lists and objects. A `Date` or a class instance that crosses is an error
that names the piece, never a changed value.

What stays is found in this order:

1. The expression, `marked.parse(post.excerpt)`, in code that can wait for it: an `async` function or a page's HTML.
2. The function that it is in, when that function can't wait, or keeps an object of the package in a variable
   (`const stripe = new Stripe(key)`). A constant like that at the top of a file stays with the functions that use it.
3. The functions that call such a function without waiting for it.
4. The whole handler: one method of an endpoint, a loader or an action. That is so when it gives `ctx.request` to a
   package, answers with a package's `Response`, uses `for await`, or keeps what a package gives in a variable.

A piece that stays gets a copy of what it is given. Where that could change a result, more code stays with it:

- A list or an object of a module that code in Bun changes in place (`todos.push(todo)`, `todos[0].done = true`), also
  through another name, a function or a package that it is given to, stays there with the code that reads it. Keep such
  data in `ctx.kv` or `ctx.db`: each process has its own copy anyway, and a restart empties it.
- A list or an object that the code around the piece reads again: in `const html = render(post); return { post, html }`
  the package `render` could have changed `post`. Give it a text, `render(post.text)`, and only that call stays.

A component is always Rust, so it can't stay there with the value. When it gives a package a list or an object that it,
or the page around it, reads again, the build prints a warning with the place and the value. A package that only reads
it is fine. With one that changes it, the request ends with a `500`, and never with an old value on the page: give it the
text it needs, or a copy, `render(structuredClone(post))`.

Where the compiler can't tell, it takes the value for changed. The types you write help it: with `text: string` in
`Post` it knows that `post.text` can't be changed.

A handler that stays is an ordinary one. Here a package answers all of `/api/auth/…` by itself:

```ts title="src/routes/api/auth/[...all]/+server.ts"
import { createAuth } from '@acme/auth'
import type { RequestContext } from 'fyrqo/server'

const auth = createAuth({ secret: process.env.AUTH_SECRET ?? '' })

export const GET = (ctx: RequestContext) => auth.handler(ctx.request)
export const POST = (ctx: RequestContext) => auth.handler(ctx.request)
```

The Rust server does all that is around it, once: it finds the route, runs hooks, guards and `after`, checks limits and
the input of `route()`, compresses and logs. Only the handler runs in Bun, with the same `ctx`. Bodies go piece by piece
in both directions, and `ctx.request.signal` is aborted when the visitor leaves. A page's HTML is still made by Rust when
its loader stays. State stays in one place: `ctx.kv`, `ctx.db`, `ctx.session`, `ctx.jobs` and `ctx.channels` ask the Rust
server. Each question takes a moment, so ask for a list rather than for each entry.

A connection that a package opens itself (`new Pool(…)`) belongs to the JavaScript alone.

The build stops, with the reason, where the app would behave differently:

- a module's `let`, or a constant that holds the time or a random value, which both sides use: each would have its own.
  Keep it in `ctx.kv`, or on one side
- code outside of a handler that needs the request (`locale()`, a cookie). Pass on its value
- hooks, guards, channels, jobs and a page's own function: they can call what stays, and can't stay themselves
- in a handler that would have to stay: `ctx.db.transaction` (use `ctx.db.batch`), `useStore`, `t()` and `fyrqo/fmt`, and
  a function of a crate (`rust:`). They work in the Rust server only
- loaders of one page of which one stays, when one changes `ctx.locals`, the session or a cookie that the other uses. They
  run at the same time, and the one in Bun has these as they were when it began
- a value of Fyrqo's own that a smaller piece gets whole: `ctx.url`, a caught error, a `fetch` response, a form. Pass on
  what it needs of it: `ctx.url.href`, `error.message`, `await response.text()`
- a function that uses `this`, `arguments` or `...rest`
- `e instanceof StripeError` in code that is compiled: it gets plain data, which is of no class. Ask in a function that
  keeps the package's object, or read `e.name`
- a function given to a package that reads a variable of yours which gets another value later

These end the request with an error that names the value: something in `ctx.locals` that is no plain data, when a handler
in Bun reads it or puts it there, and the bytes of a file in `ctx.files` there, of which it gets the text.

Bun has to be on the machine that runs the server: `bun` on the `PATH`, or `FYRQO_BUN` with the path of the binary.
[`rustAdapter()`](/docs/containers#rust) puts it into the image. An app without such code needs none, and is one program
as before. `backend: { javascript: 'refuse' }` stops the build instead of keeping JavaScript. That is always so for
desktop and mobile apps, Cloudflare Workers and Windows, where no Bun can run beside the program.

One Bun process runs all of it at first. When it computes the whole time while calls wait for each other, the server
starts another, and so on, up to the processors that it uses itself. A call goes to the process with the fewest at work.
Calls that only wait, for a database or another server, need no second one. In our tests each
further process took 13 to 40 MB of memory, by what it did.

A function or a route that keeps its process for ten milliseconds or more would hold up all other calls there. The server
finds it, and gives such calls processes of their own, as many as above at most and with a lower priority. They end after
five minutes without work, and [`server.aside: false`](/docs/deployment#capacity) turns them off.

`backend: { processes: 4 }` in `fyrqo.config.ts` starts that many at once, and no more. With a limit for a program that
both the server and this JavaScript call (`duoryn.processes`), there is one unless you set a number. What more of them
bring depends on what the function does. Measured on a machine with 12 cores, 64 requests at once:

| Processes | Requests a second: a short function | One that computes for 1 ms |
| --- | --- | --- |
| 1 | 1 | 1 |
| 2 | 1.4 times as many | 2 times as many |
| 4 | 1.5 times as many | 3.9 times as many |

A process that ends takes only its own calls with it, and the others
go on, so the 503 below comes only when none runs.

Each process loads the modules of the app for itself, those for long calculations too. What they keep in a variable (a cache, a counter, a pool of
connections) is there once for each process, as with several [workers](/docs/deployment#capacity) of the TypeScript
server. Keep what all of them need in `ctx.kv` or `ctx.db`, or set
`backend: { processes: 1 }`.

Until Bun answers again after it ended, what needs it is answered with a 503, and `/_fyrqo/ready` says no. A request that
was at work then ends with a 500. It is never sent a second time.

A call takes longer than one of a compiled function. Give a piece all of its work at once: one call with a list is
faster than one for each entry. Where speed counts, use a crate:
`fyrqo packages` checks which packages of your app could be compiled, and names crates that do the same:

```sh
fyrqo packages
```

```txt
  1 of 3 npm packages compile to Rust
  tiny-math 1.2.0: compiles to Rust
  slugify 1.6.6: stays JavaScript, ships no TypeScript source
    Rust has the crate slug (slug::slugify(text)): `fyrqo add crate:slug`
```

A package compiles when it ships the TypeScript source of everything it exports, all of that follows
[the rules](/docs/rust-rules), and so does every package it imports. Type declarations (`.d.ts`) are not source. The
check reads packages and runs none of their code.

The result goes into `fyrqo.packages.json`, sorted and without dates or folders of your machine. Commit it.
`fyrqo add` and `fyrqo build` keep it up to date once it is there, and `fyrqo packages --check` fails in CI when it is
not. For now it is a report: no build uses it yet.

### Errors of a Rust function

An `Err` is a thrown `Error` with that text, on both runtimes. A `catch` in TypeScript sees it in `e.message`. When nothing catches it, the visitor gets a 500 that says "Something went wrong", and the text goes to the log and to [`handleError`](/docs/error-handling#reporting-errors): it may name a host, a query or a file. `fyrqo dev` shows it on the page. So `.map_err(|e| e.to_string())?` is safe for everything that should not happen. A panic (an `unwrap()` that finds nothing) is treated as such an `Err`.

What the visitor should hear is not an `Err` of an `#[fyrqo::export]` function. Return it as a value, and answer with `error()`. (An [`#[fyrqo::api]` function](#the-request-of-an-endpoint) can give `Err(fyrqo::error(404, "No such price"))` itself.)

```rust title="server/src/lib.rs"
#[fyrqo::export]
pub fn price(list: &str, name: &str) -> Result<Option<f64>, String> {
    let found = list.lines().find_map(|line| line.strip_prefix(name)?.strip_prefix('='));
    found.map(|price| price.parse().map_err(|e| format!("{name}={price}: {e}"))).transpose() // an `Err` for the log
}
```

```ts title="src/routes/api/prices/[name]/+server.ts"
import { error, json, type RequestContext } from 'fyrqo/server'
import { price } from 'rust:server'

const PRICES = 'tea=4.5\ncup=12'

export const GET = async (ctx: RequestContext<'/api/prices/[name]'>) => {
  const found = await price(PRICES, ctx.params.name)
  if (found === null) throw error(404, 'No such price') // `None` in Rust
  return json({ price: found })
}
```

### As WebAssembly

On Cloudflare and Vercel's Edge runtime the TypeScript server calls your crate as a WebAssembly module. A function runs there from start to end, with no operating system under it:

- **The time** is `ctx.platform.now_ms()` or `chrono::Utc::now()`. The standard library's `SystemTime::now()` and `Instant::now()` panic.
- **Crates that use JavaScript** get it: `chrono` for its clock, `getrandom` and `uuid` for random bytes with their JavaScript feature, your own code with `js-sys`. The build connects them with `wasm-bindgen`. When it is missing, the build says which version of `wasm-bindgen-cli` to install. A fresh checkout, as in CI, takes the newest one. To stay at a version, name it in your crate: `wasm-bindgen = "=0.2.130"` under `[target.'cfg(target_arch = "wasm32")'.dependencies]`.
- **Nothing to wait for:** an `.await` of a timer, a request or a store is an error. Do that in TypeScript, and pass the function what it needs. Work you hand to `ctx.platform.wait_until` is done before the call ends, by the same rule.
- **No threads, files, sockets or C code.** A crate that asks its host for anything but JavaScript stops the build, which names it.

A panic ends its own call. The error says which function it was, where and why, and the visitor gets a 500. The next call has a new module, whose `static` values start again.

## Exact types with `#[derive(fyrqo::Data)]`

Derive `fyrqo::Data` on the types your exports return, and their TypeScript type follows serde exactly: `rename`, `rename_all`, `tag`, `content`, `untagged`, `skip`, `default`, `skip_serializing_if` and `flatten` are read, and enums become unions.

```rust title="server/src/lib.rs"
#[derive(serde::Serialize, fyrqo::Data)]
#[serde(rename_all = "camelCase")]
pub struct Post { pub slug: String, pub published_at: Option<String>, pub blocks: Vec<Block> }

#[derive(serde::Serialize, fyrqo::Data)]
#[serde(tag = "kind")]
pub enum Block { Text { body: String }, Image { src: String } }

#[fyrqo::export]
pub async fn get_post(slug: String) -> Result<Post, String> {
    let blocks = vec![Block::Text { body: "Hello".into() }];
    Ok(Post { slug, published_at: None, blocks })
}
```

```ts title=".fyrqo/types/rust.d.ts (generated)"
export type Post = { slug: string; publishedAt?: string | null; blocks: Block[] }
export type Block = { kind: "Text"; body: string } | { kind: "Image"; src: string }
```

A TS loader that returns `await get_post(slug)` then types `PageProps<'/blog/[slug]'>['data']` from Rust. `Post::ts()` and `Post::schema()` (JSON Schema) are also there at runtime. Fields must be `Data` too: std types, `Option`, `Vec`, maps, tuples, `Box`/`Arc` and `serde_json::Value` (`unknown`) are; generic types are not supported yet. `fyrqo sync` reads the same types from the source without compiling, and Fyrqo's tests keep the two identical. Structs without the derive keep the older approximate typing (`export interface`), which will be removed in a later minor.

## Typed routes in Rust

`fyrqo sync` also writes `.fyrqo/rust/routes.rs` when the app has a crate: one type per route id, with its params struct and `href`. Include it with `fyrqo::routes!()`:

```rust title="server/src/lib.rs"
fyrqo::routes!(); // mod routes { pub struct BlogSlug; pub struct BlogSlugParams { pub slug: String } … }

pub fn first_post() -> String {
    routes::BlogSlug::href("hello-world") // "/blog/hello-world"
}
```

An app built from Rust alone (`App::builder()`) registers handlers by route type, so a misspelled route is a compile error and params arrive as a struct:

```rust
let app = App::builder()
    .page_loader::<routes::BlogSlug, _, _, _>(|ctx, params| async move { load_post(&params.slug).await })
    .endpoint::<routes::ApiUsersId, _, _>(Method::GET, |ctx, params| async move { Ok(json(&find(&params.id))) })
    .build()?;
```

`page_loader` returns a `fyrqo::Data` type; `page_action` is the same for form posts.

`fyrqo::routes!()` and `fyrqo_worker::bindings!()` look for the nearest `.fyrqo` folder above the crate. If the app moves it ([`workDir`](/docs/project-structure#the-work-folder)), tell Cargo where it is. The Fyrqo CLI sets `FYRQO_WORK_DIR` for its own builds; this file sets it for `cargo check` and your editor:

```toml title=".cargo/config.toml"
[env]
FYRQO_WORK_DIR = { value = "node_modules/.fyrqo", relative = true }
```

## Build options

`rust.jobs` (default: half the CPU cores) keeps memory low; `rust.targetDir` shares compiled crates between projects. That folder stays below `rust.cacheBytes` (default: 10 GiB): after a build that finds it larger, what no build has used for the longest time goes. A `targetDir` of your own is left alone unless you set the size too. Projects and services can build at the same time: each writes and takes files of its own there. See [Configuration](/docs/config).

On Alpine and other systems with musl, Fyrqo compiles `rust:` functions for a Bun, Node or Deno server with `-C target-feature=-crt-static`, because a library that these load has to use their C library. It adds the flag to yours: to `RUSTFLAGS`, or to those of your target in `.cargo/config.toml`. Cargo ignores `build.rustflags` once a target has flags, so put yours under the target there: `[target.x86_64-unknown-linux-musl]`.
