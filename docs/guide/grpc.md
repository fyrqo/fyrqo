---
title: Unary gRPC and Connect
description: Define a typed POST contract once, call it over Connect, export a proto3 service, and serve the same wire messages over HTTP/2 in Node or Rust.
section: Data & server
order: 23
---

# Unary gRPC and Connect

Use `unaryRpc` from `fyrqo/openapi` for one request and one response. [Browsers](#call-it-from-the-browser) can use Connect over ordinary HTTP. Native gRPC clients need HTTP/2 all the way to a host that sends trailers. Fyrqo's Node HTTPS server and native Rust HTTP/2 host support that path. Use Connect on hosts that expose only a Fetch response, including browser-facing edge handlers.

Connect JSON clients can omit empty repeated fields, including inside a nested message.
The binary decoder merges fragments of a singular nested message and skips unknown groups
within its size, nesting and value limits. An unexpected handler or output failure passes
through the endpoint’s `handleError` reporting path. The client receives only a wire status.

## Define the operation

The [contract](/docs/openapi) supplies the POST path, the body and the success schema. Use a fixed path of the form `/package.Service/Method` or `/Service/Method`. The service name and path are case-sensitive. Avoid a deployment URL prefix for standard gRPC clients.

```ts title="src/echo.ts"
import { contract, s, unaryRpc } from 'fyrqo/openapi'

const message = s.object({ text: s.string().min(1) })

export const sendContract = contract({
  method: 'POST',
  path: '/demo.Echo/Send',
  body: message,
  responses: { 200: message },
})

export const send = unaryRpc(sendContract, {
  requestTags: { text: 1 },
  responseTags: { text: 1 },
  maxBytes: 64 * 1024,
  maxValues: 256,
})
```

On the TypeScript runtime, export the implementation on the matching endpoint. [In Rust](#export-the-wire-contract) you register a handler instead. The handler gets the normal request context and validated input. It returns data matching the 200 schema. The route retains contract metadata for documentation and route rules. Keep authentication, CORS and rate limits on the route or in its enclosing hooks.

<!-- TypeScript runtime only: a Rust app registers a handler written in Rust -->
```ts title="src/routes/demo.Echo/Send/+server.ts"
import { error } from 'fyrqo/server'
import { send } from '../../../echo.ts'

export const POST = send.implement((_ctx, input) => {
  if (input.text === 'nobody') throw error(404, 'No such person')
  return { text: input.text }
})
```

The typed caller is for servers, scripts and tests: `fyrqo/openapi` is not part of a browser build. It sends binary Connect. Supply the server origin, input and optional request headers, abort signal or custom `fetch` function. In server code, use the fetch implementation supplied by your application when it enforces an outbound policy. A redirect fails the call.

```ts title="scripts/say-hello.ts"
import { send } from '../src/echo.ts'

const reply = await send.call('https://echo.example.com', { text: 'Hello' })
console.log(reply.text)
```

For a custom Fetch integration, `send.handle(request, input => input)` accepts a request that the caller has already routed and authorized. Mount it only at the contract path. It does not run the framework's routing hooks itself.

## Refuse a call

A handler refuses with `throw error(status, message)`, as every other endpoint does and as the one above does for `nobody`. The caller gets a code and the message, and nothing is reported.

| `error()` | `grpc-status` | Connect |
| --- | --- | --- |
| `401` | 16 | `unauthenticated`, HTTP 401 |
| `403` | 7 | `permission_denied`, HTTP 403 |
| `404` | 5 | `not_found`, HTTP 404 |
| `409` | 10 | `aborted`, HTTP 409 |
| `429` | 8 | `resource_exhausted`, HTTP 429 |
| Another status below 500 | 3 | `invalid_argument`, HTTP 400 |
| 500 and above | 13 | `internal`, HTTP 500. It is reported as a failure, and the message stays on the server |

A Rust handler returns `Err(Fault::Refused(404, "No such person".into()))`. The typed caller throws an `ApiError` with the `status`, the `message` and the answer as `problem`: `{ code: 'not_found', message: 'No such person' }`.

## Call it from the browser

The endpoint takes Connect's JSON form, too, so an island calls it with the [typed client](/docs/openapi#typed-client), as any other
endpoint. The header names the protocol: without it the answer is `400`.

```tsx title="src/components/Echo.tsx"
'use island'
import { signal } from 'fyrqo'
import { createClient } from 'fyrqo/client'
import type { sendContract } from '../echo.ts'

// Only the type: the schemas stay out of the browser's files.
const operation: typeof sendContract = { method: 'POST', path: '/demo.Echo/Send' }

export function Echo() {
  const text = signal('')
  const send = async () => {
    const reply = await createClient().call(operation, {
      body: { text: 'Hello' },
      headers: { 'connect-protocol-version': '1' },
    })
    text.value = reply.text
  }
  return <button type="button" onClick={send}>Say hello {text.value}</button>
}
```

## Export the wire contract

Run this in a build script when distributing the contract. Generate the files from the same revision as the service. No schema compiler runs at request time.

```ts title="export-rpc.ts"
import { send } from './src/echo.ts'

await Bun.write('echo.proto', send.proto)
await Bun.write('echo.json', JSON.stringify(send.descriptor))
```

Use the `.proto` file with a standard proto3 compiler to generate a gRPC client. Each operation emits one stand-alone service definition. The JSON descriptor is a build input for a native Rust endpoint. Only read trusted descriptors bundled with your application.

```rust
use fyrqo::{App, Method, rpc::UnaryRpc, serde_json};
use std::sync::Arc;

let rpc: Arc<UnaryRpc> = Arc::new(serde_json::from_str(include_str!("echo.json"))?);
let path = rpc.path.clone();
let app = App::builder().api(Method::POST, &path, move |ctx| {
    let rpc = rpc.clone();
    async move {
        Ok(rpc.handle(&ctx, |value: serde_json::Value| async move { Ok(value) }).await)
    }
}).build()?;
```

A Rust handler can instead take a struct implementing `serde::de::DeserializeOwned` and return a serializable struct inside `Result<_, fyrqo::rpc::Fault>`. Both directions use the descriptor's schemas. Register this handler explicitly in a Rust app.

## Wire format and limits

| Contract schema | Protobuf field |
| --- | --- |
| `s.string()` | UTF-8 `string` |
| `s.boolean()` | `bool` |
| `s.integer()` | ZigZag `sint32`, from −2,147,483,648 to 2,147,483,647 |
| `s.number()` | Finite `double` |
| Fixed `s.object(...)` | Nested message |
| `s.array(...)` of any of these | Repeated field, accepting packed and unpacked numbers |

Use object schemas for the root messages. Optional scalars preserve the distinction between a missing field and zero, false or an empty string. Missing repeated fields decode to empty arrays. Use an optional wrapper message if a missing list and an empty list mean different things. Unions, maps, raw bytes, 64-bit integers and nested arrays are outside this subset.

By default field numbers start at one in declaration order within each message. For a public wire format, pin field numbers with `requestTags` and `responseTags` before sharing the schema. Supply every field in a pinned message, including dotted nested paths such as `'child.name'`. Never reuse a deleted tag. Duplicate tags, reserved tags 19000–19999 and unknown names fail when the operation is defined. Decoders skip unknown fields for forward compatibility.

`maxBytes` defaults to 10 MiB per message. `maxValues` defaults to 65,536 and counts fields, repeated containers, their elements and unknown fields. Configure both per operation. The host and route body limits also apply to the entire request, including gRPC's five framing bytes. Keep those limits high enough for the largest permitted frame.

Connect clients send `Connect-Protocol-Version: 1` with `application/proto` or `application/json`. JSON uses the contract's field names. Extra object fields are rejected to keep undeclared server data out of responses. Native gRPC uses `application/grpc` or `application/grpc+proto`, with one uncompressed message. Success ends with `grpc-status: 0` in HTTP/2 trailers. Malformed input, oversized messages, unsupported compression and failures of the handler map to status 3, 8, 12 and 13 respectively. Connect reports those failures as JSON errors with HTTP 400, 429, 501 and 500.

This API covers unary calls with identity message encoding. Streaming RPC, gRPC-Web and automatic deadline propagation are outside its scope. For event streams or persistent channels see [Realtime](/docs/realtime).
