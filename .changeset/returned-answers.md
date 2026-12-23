---
"fyrqo": minor
---

`redirect()`, `error()`, `notFound()` and any other `Response` answer the request whether you throw or return them, on both runtimes. `return redirect('/login')` in a loader and `return error(403)` in a guard now do what `throw` does.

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
