---
title: Duoryn functions
description: Call functions of your app's own .duo files from TypeScript. They run as WebAssembly on every host and in islands, with generated types. Experimental.
section: Deploy
order: 13
---

# Duoryn functions

> **Experimental.** The `duo:` import and its option may still change in a minor version.

[Duoryn](https://www.duoryn.com) is a small language with exact integers and types that are checked before anything runs. Put a `.duo` file into your app and call its functions from TypeScript. The build compiles them to WebAssembly, so they run in the server on every host and in the browser.

```duoryn title="src/lib/prices.duo"
/// An order, in cents.
record Order {
    cents: List<Int>
    percent: Int = 19
}

record Total { net: Int, tax: Int }

/// Adds up an order.
fn total(order: Order) -> Result<Total> {
    var net = 0
    for amount in order.cents { net += amount }
    if net < 0 { return Err("an order cannot be negative") }
    return Ok(Total { net: net, tax: net * order.percent / 100 })
}
```

```ts title="src/routes/api/total/+server.ts"
import { json } from 'fyrqo/server'
import { total } from 'duo:lib/prices'

export const GET = async () => json(await total({ cents: [1250, 399] })) // {"net":1649,"tax":313}
```

`duo:lib/prices` is `src/lib/prices.duo`: the path from `src/`, without the ending. You can import all functions of the file that are not `private`. Each one gives a promise. The file can `use` other `.duo` files and the packages of its `duoryn.toml`.

An app without a `duo:` import needs no compiler, and its build is the same as before.

## The compiler

Get the **portable edition** from [duoryn.com/get-started](https://www.duoryn.com/get-started). It is one `.mjs` file, which Fyrqo runs with Bun. The native edition for Linux makes no WebAssembly. Fyrqo never downloads a compiler by itself. It looks in this order:

1. `duoryn.compiler` in the config, a path from the project's folder
2. the environment variable `FYRQO_DUORYN`
3. `duoryn` on the `PATH`

```ts title="fyrqo.config.ts"
import { defineConfig } from 'fyrqo/config'

export default defineConfig({ duoryn: { compiler: 'tools/duoryn.mjs' } })
```

The build, `fyrqo dev`, `fyrqo sync` and tests that load the app need it, so a CI needs it too. What you deploy has the compiled functions. The output is kept in `.fyrqo/cache` until a file it is made of, or the compiler, changes. A mistake in a `.duo` file stops the build with its file, line, column and code, and `fyrqo dev` shows it and goes on after the next change.

## Types

The build, `fyrqo dev` and `fyrqo sync` write `.fyrqo/types/duo.d.ts` with the functions, their records and enums, and your `///` comments. Without a compiler, `fyrqo sync` warns and keeps the types that are there.

```ts title=".fyrqo/types/duo.d.ts (generated)"
declare module 'duo:lib/prices' {
  export interface OrderInput { cents: number[]; percent?: number }
  export interface Total { net: number; tax: number }
  export function total(order: OrderInput): Promise<Total>
}
```

## Values

Arguments and results are plain data, as JSON has it. A record is an object, a `List` an array, `None` is `null`, and an enum a text or an object. A field with a default value may be missing. A `Date`, a `Map`, a class or `NaN` as an argument is an error.

A JavaScript number holds an `Int` exactly up to 2^53. A larger result is a `RangeError`, not a rounded number: return it as `Text`.

## Errors

An `Err` rejects the promise with a `DuorynError`, whose message is the reason. A function that stops at a mistake, such as an index outside of a list, does the same with `failed: true`. Its message has the file and the line, so it belongs in the log and not on a page. An error that you don't catch in server code is logged, and the visitor gets a 500 without the message.

```ts
import { error, json } from 'fyrqo/server'
import { total, type DuorynError } from 'duo:lib/prices'

export const GET = async () => {
  try {
    return json(await total({ cents: [-5] }))
  } catch (e) {
    const { name, failed, message } = e as DuorynError
    if (name === 'DuorynError' && !failed) throw error(400, message)
    throw e
  }
}
```

The next call works as usual after both.

## In the browser

An [island](/docs/islands) imports the same functions. The browser fetches the `.wasm` file when a function is called for the first time, not when the page loads, and keeps it: its address changes only with its content. The example above is about 160 KB, or 50 to 60 KB when the host compresses it.

- **Security policy.** A [Content Security Policy](/docs/security#content-security-policy) lets WebAssembly run once `script-src` has `'wasm-unsafe-eval'`. Fyrqo does not add it for you. Without it, the first call fails with a `CompileError`.

  ```ts title="fyrqo.config.ts"
  import { defineConfig } from 'fyrqo/config'
  import { securityHeaders } from 'fyrqo/plugins'

  export default defineConfig({
    duoryn: { compiler: 'tools/duoryn.mjs' },
    plugins: [
      securityHeaders({ preset: 'strict', csp: { 'script-src': ["'self'", "'wasm-unsafe-eval'"] } }),
    ],
  })
  ```

- **Anyone can read it.** Name a file `prices.server.duo`, or put it into `src/server/`, and the build refuses it in an island, as it does for [other server-only modules](/docs/server-and-browser-code#server-only-modules).

## Where they run

| Where | How the module gets there |
| --- | --- |
| Bun, Node, Deno | a file next to the server's code, read at the first call |
| Cloudflare, Vercel's Edge runtime | imported by the Worker or the function, as those hosts ask for |
| Browser | fetched at the first call |
| `fyrqo dev`, [`loadApp`](/docs/testing) | from the build's cache; `fyrqo dev` updates when a `.duo` file changes |
| [Rust server](/docs/rust-backend) | in the JavaScript beside the server, which Bun runs |

A Rust Worker on Cloudflare and Tauri apps have no JavaScript beside their program, so a `duo:` call in their server code stops the build.

## Limits

- A `.duo` file gives functions, not routes or pages. Fyrqo does not compile TypeScript to Duoryn.
- As WebAssembly a function has no files, no network and no other programs. Do that in TypeScript and pass on what it needs.
- A call blocks its thread until the result is there. In a server, other requests wait for a long one.
- Each file you import from is a module of its own, which is loaded once per process and takes about 13 MB of memory.
- A function takes at most 16 parameters, and none of the type `Bytes` or with a type parameter.
