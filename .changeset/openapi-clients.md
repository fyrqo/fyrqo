---
'fyrqo': minor
---

Clients from OpenAPI documents (RFC 0019). `clients: { billing: { openapi } }` in the config takes a URL, a file
(JSON or YAML) or a package; `fyrqo sync` writes `.fyrqo/types/clients/<name>.d.ts`, so
`createClient<Clients['billing']>()` is typed with paths, params, query, bodies, responses and the problem of each
declared error status, from any OpenAPI 3.0, 3.1 or 3.2 document. `ClientSchemas['billing']` holds its named schemas.
Only `fyrqo sync` fetches a URL: it keeps a copy in `clients/<name>.json`, which builds read, so they stay offline.
`fyrqo api diff <old> <new>` lists each change between two documents as breaking or not (`--fail-on breaking` for
CI, `--json`). The app's own `ApiPaths` now also reads `allOf`, `oneOf`, 3.0's `nullable`, tuples and `$ref`s to
parameters, request bodies and responses. See
[Other services' APIs](https://www.fyrqo.com/docs/openapi#other-services-apis).
