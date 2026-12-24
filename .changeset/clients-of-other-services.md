---
"fyrqo": patch
---

Changes (API): the types that `fyrqo sync` writes for [another service's OpenAPI document](https://www.fyrqo.com/docs/openapi#other-services-apis) say what the client really sends. An operation that takes neither JSON nor a multipart form, such as `application/x-www-form-urlencoded`, has `body: never`, and `fyrqo sync` says how many there are. An object in the query has a name for each field (`'created[gte]'`), and a list with `explode: false` is a text (`'id,name'`). Such calls compiled before, and sent JSON, `created=[object Object]` or a parameter for each item, which the service could not read.

**What to do:** run `fyrqo sync`. TypeScript names the calls. Use `fetch` for an operation with `body: never`.

Changes (API): the same types accept right calls that they refused. A body that the document does not require may be left out, and a `GET` has none. The file of a form is a `Blob`, and a form that is no object with a file is a `FormData`. A required `readOnly` field is optional in what is sent, a `writeOnly` one in an answer. The answer has the type of every 2xx status, not of the first alone.

Changes (API): a `$ref` to a schema that the service's document does not have is `unknown`. It was an error in the generated file, or `any` with `skipLibCheck`. And when a service can't be reached and a merge left its copy in `clients/` broken, `fyrqo sync` names that file and types the other clients. It stopped with `JSON Parse error`.

Changes (API): the typed client keeps the `content-type` header that a call or the client's options give, such as `application/merge-patch+json`. It wrote `application/json` over it.
