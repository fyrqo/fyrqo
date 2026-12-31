---
"fyrqo": minor
---

Changes (Build): an app sees the types of another app's API, not its source (RFC 0055). `fyrqo sync`, `fyrqo dev` and `fyrqo build` have your TypeScript write declarations of each app's endpoints, with the options and the global types of that app, and the generated project of each other app refers to them. The caller no longer needs the API's `Env`, and does not check its files with its own compiler options. In an editor, a change of a schema still shows in the caller at once.

**What to do:** where an app has a `tsconfig.json` of its own, name the apps it calls: `"references": [{ "path": "../../.fyrqo/services/api/tsconfig.client.json" }]`. Run `fyrqo sync` before `tsc -p`.

Changes (API): the helper types take a route of another app: `ResponseOf<Services['api'], '/users/[id]'>`, with a method or a status after it. So do `Params`, `Query`, `Body`, `ErrorOf`, `RequestOf`, `ApiResult`, `ApiErrorOf` and `isApiError`.

`createClient({ init: { credentials: 'include' } })` sends the visitor's session cookie to an API on another origin. `init` takes what goes to `fetch` with each call. The guide [APIs and services](https://www.fyrqo.com/docs/services#the-visitors-session) shows both sides.

What a function beside your endpoints returns has a public name, also without a type written by hand: `ProblemResponse` of `problem()` in `fyrqo/openapi`, `ClientCall` and `ClientVerb` of a client in `fyrqo/client`, `Jobs` and `ServerChannels` in `fyrqo/server`. TypeScript wrote no declaration for a file with such a function. When it still cannot, `fyrqo sync` names that file and what TypeScript says of it.
