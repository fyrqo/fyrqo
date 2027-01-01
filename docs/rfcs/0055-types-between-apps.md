# RFC 0055: Types and calls between the apps of a project

- Start date: 2026-12-31
- Author(s): axxra
- Status: implemented (2027-01-01; accepted on 2026-12-31)

## Summary

`ResponseOf<Services['api'], '/users/[id]'>` names a part of another app's API, as `ResponseOf<'/users/[id]'>` does for
the app's own. `createClient({ init: { credentials: 'include' } })` sends the visitor's cookies to it. And an app sees the
types of another without that app's global types and compiler options.

## Motivation

Apps of one project call each other with `createClient<Services['api']>()`. Three things around it are missing.

The helper types take a route id of the app itself. For another app one writes
`ResponseOf<(typeof import('../../api/routes/users/[id]/+server.ts'))['GET']>`.

A page at `app.example.com` that calls `api.example.com` with a session cookie needs `credentials: 'include'`. The client
has no option for it, only a hook, and its export `credentials()` is about something else.

`Services` reaches the endpoints with `typeof import()`. That brings their source into the caller's program, where
TypeScript checks it again: with the caller's options, and without the types that only the API has, such as `Env`.

## Design

**Names for another app's operations.** `Params`, `Query`, `Body`, `ResponseOf`, `ErrorOf`, `RequestOf`, `ApiResult`,
`ApiErrorOf` and `isApiError` take an API, a route of it and a method: `Body<Services['api'], '/users', 'PUT'>`. Without
the method it is the one they have today: `POST` for `Body`, `GET` for the others. `ResponseOf` takes a status after the
route or after the method. `Clients['billing']` is an API too, with the paths of its document. A route that is not there
is an error that lists the routes with that method, and a wrong method one that lists the route's. All present forms stay.

**`init`.** What it holds goes to `fetch` with each call: `credentials`, `cache`, `mode`. The method, the headers, the body
and the signal are the client's, and not part of its type. A hook can change it for one call.

**Which failure it was.** `isNetworkError(error)` says that no answer came. Chrome, Firefox and Safari throw a `TypeError`
with other words each, and a mistake in a hook is a `TypeError` too. So the client decides by the place: what `fetch`
rejects with, while no signal has ended the call, is noted in a `WeakSet`, and the function looks there. A timeout, a call
that the page ended, an answer and an error of a hook are not in it. An answer that CORS refuses is: a page cannot see the
difference. After `error instanceof ApiError`, `problem` is `unknown` and no longer `any`.

**A 401 that waits for a person.** `auth.challenge` may open a sign-in dialog. The answer is read before it is asked, so the
`timeout` of the first try cannot end it: closing the dialog later leaves the 401, not a `TimeoutError`.

**Declarations.** `fyrqo sync`, `fyrqo dev` and a full `fyrqo build` have the project's TypeScript write the declarations of
each app's endpoints, with that app's options and types, and a project beside them (`tsconfig.client.json`). The
generated project of every other app names it in `references`. TypeScript then reads the declarations where `tsc -p` runs,
and the source in an editor. So a change of a schema shows in the caller at once, as before.

Each declaration is read once alone. One with a name that nothing explains would be `any` for the callers. Its endpoint
stays out of the project, so they read its source as today, and `fyrqo sync` says which and why.

## Drawbacks

- An app with a `tsconfig.json` of its own has to write the reference itself: TypeScript does not hand `references` on with
  `extends`.
- `tsc -b` does not work with these projects.
- In an editor, a type that is inferred from the API's own `Env` is `any` for a caller. `tsc` knows it.
- Noting the network's failures costs every client 35 B, also one that never asks. The function itself is left out.
- `fyrqo sync` takes longer: 0.5 s for two small apps with TypeScript 7, 4 s with TypeScript 5 or 6. It is skipped while no
  file of the API's program has changed.

## Alternatives

- **The API's global types in the caller's program.** Two apps with an `Env` each would have one with the bindings of both,
  and the caller would still check the API's files with its own options.
- **Finished types in `services.d.ts`, as for a document in `clients`.** A change would show only after a command.
- **`isNetworkError` by the error's text.** It would cost a client that does not use it nothing, and break with the next
  browser version.
- **`credentials: 'include'` as an option of its own.** Shorter, but beside `credentials()` it says two things with one
  word, and the next option of `fetch` would need another.
