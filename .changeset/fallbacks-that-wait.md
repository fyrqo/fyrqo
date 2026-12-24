---
"fyrqo": patch
---

An `<Await>` or a `<Suspense>` whose `fallback` waits for data itself, such as an async component in it, shows its whole content once that is there. On the TypeScript servers the parts of the content that wait for data stayed what the fallback had shown in their place.
