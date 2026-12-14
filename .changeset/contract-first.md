---
'fyrqo': minor
---

Contract first (RFC 0019 §2): `contract({ method, path, …schemas })` declares an endpoint in a module islands, tests and
other services can import, and `implement(contract, handler)` serves it with validated, typed input, on both runtimes. A
response that is not the contract's body is a type error, and a contract whose method or path is not its route's fails
the build. The typed client calls a contract with `api.call(getUser, { params })`. `fyrqo/client` exports `Params`,
`Query`, `Body`, `ResponseOf`, `ErrorOf` and `RequestOf`, which take a route id, an OpenAPI path, a contract or a
`route()` handler; `LoaderData` and `ActionData` also take a route id. The generated API types carry every declared
response by status.
