---
"fyrqo": patch
---

- `fyrqo sync` and `fyrqo build` write the types of a named app's adapter, such as `Env` and `Platform.env` on Cloudflare. Only `fyrqo dev` did, so `fyrqo sync && tsc -p services/api` stopped in a fresh checkout with `Cannot find name 'Env'`. `fyrqo sync` also writes the locales and the `bindings` of each named app.
- `fyrqo sync` says when the typed client of an app stays empty because its hooks answer for an API that Fyrqo cannot see, and the generated `services.d.ts` says it at that app. The guide [Bring an existing API](https://www.fyrqo.com/docs/existing-api#types-for-its-callers) shows how its callers get types.
