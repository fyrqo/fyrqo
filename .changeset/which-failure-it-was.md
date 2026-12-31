---
"fyrqo": minor
---

Changes (API): after `error instanceof ApiError`, `error.problem` is `unknown` and no longer `any`.

**What to do:** where the type check now stops, name the endpoint: `isApiError<'/api/users/[id]'>(error)` types `problem` by `status`. `isApiError(error)` alone gives the fields of any problem.

`isNetworkError(error)` from `fyrqo/client` says that no answer came to a call, in the same way in each browser. A timeout, an aborted call and an answer of the API are not network errors.

When `auth.challenge` of the typed client waited longer than the `timeout`, for a sign-in dialog say, and then returned `false`, the call failed with a `TimeoutError`. It now fails with the 401.

Changes (API): an app that calls its API with the typed client loads other `client code` for it, `at most 0.1 KB more` with Brotli.
