---
title: Duoryn functions
description: Call functions of your app's own .duo files from TypeScript. They run in a program beside the server or as WebAssembly, on every host and in islands, with generated types. Experimental.
section: Deploy
order: 13
---

# Duoryn functions

> **Experimental.** The `duo:` import and its option may still change in a minor version.

[Duoryn](https://www.duoryn.com) is a small language with exact integers and types that are checked before anything runs. Put a `.duo` file into your app and call its functions from TypeScript. The build compiles them to a small program beside your server, or to WebAssembly where there can be none, so they run on every host and in the browser.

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

Get the **portable edition** from [duoryn.com/get-started](https://www.duoryn.com/get-started). It is one `.mjs` file, which Fyrqo runs with Bun. It makes both forms, on every system. The native edition for Linux makes no WebAssembly. Fyrqo never downloads a compiler by itself. It looks in this order:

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

The build decides it for each app from the host and the system of the server, and prints a line for each file:

```text
lib/prices.duo: program (linux-x64)
lib/prices.duo: WebAssembly (Duoryn has no native form for macos-arm64)
```

- **A program beside the server.** On Linux with an x86-64 processor, Bun, Node and Deno start one program with all your `.duo` files when the first function is called, and call it over a local socket that only the same user can open. It lies next to the server's code as `fyrqo-duoryn`, and needs nothing installed. The server starts it, watches it and ends it with itself. A [Rust server](/docs/rust-backend) does the same, and calls the program itself: no Bun runs for it. It starts the first process with itself, so a program that is missing or made for another system stops the server at its start.
- **WebAssembly in the JavaScript that calls it** everywhere else, and always in the browser. For a Rust server on such a system that is the [JavaScript beside it](/docs/rust-backend#npm-packages).

The calls, the types, the results and the errors are the same in both. `fyrqo dev` and [`loadApp`](/docs/testing) use the form of the server where this machine can run it, else WebAssembly.

<!-- languages:start (generated by scripts/gen-languages.ts) -->

| Host | How the functions run |
| --- | --- |
| Bun | A program beside the server, else WebAssembly |
| Node | A program beside the server, else WebAssembly |
| Deno | A program beside the server, else WebAssembly |
| Rust server | A program beside the server, else WebAssembly in the JavaScript beside the server. Not for `windows-x64` and `windows-arm64`: On Windows no JavaScript runs beside a Rust server. It would take a named pipe in place of the local socket, on both sides |
| Netlify | WebAssembly |
| AWS Lambda | WebAssembly |
| Cloudflare | WebAssembly |
| Rust Worker on Cloudflare | No: A Rust Worker has no JavaScript beside the program that could run WebAssembly. |
| Vercel | WebAssembly |
| Static pages | WebAssembly (while the pages are made) |
| Tauri app with its server code in Rust | No: A Tauri app has no JavaScript beside the program that could run WebAssembly. |
| Host of another adapter | WebAssembly (not tried yet) |
| Edge host of another adapter | WebAssembly (not tried yet) |
| Browser | WebAssembly |

| System of the server | Native form |
| --- | --- |
| `linux-x64` | Yes |
| `linux-arm64` | No: Duoryn has no native form for linux-arm64. |
| `linux-x64-musl` | Yes (the same program, which needs no C library) |
| `linux-arm64-musl` | No: Duoryn has no native form for linux-arm64-musl. |
| `macos-x64` | No: Duoryn has no native form for macos-x64. |
| `macos-arm64` | No: Duoryn has no native form for macos-arm64. |
| `windows-x64` | No: Duoryn has no native form for windows-x64. |
| `windows-arm64` | No: Duoryn has no native form for windows-arm64. |

<!-- languages:end -->

"Not tried yet" is an entry that nobody has built and called on such a system. The build takes it only when there is no other form. Netlify, AWS Lambda, Cloudflare and Vercel were tried with the runtime of the host on a Linux machine, not in an account there.

Does the server run on another system than the one that builds? Say it with [`backend.system` or `--system`](/docs/deployment#build-for-another-system).

## What a function may use

| What | Program | WebAssembly |
| --- | --- | --- |
| console, clock, random numbers | yes | yes |
| files, network, databases, other programs, environment variables | yes | no |
| the standard input, arguments of the command line | no | no |

The build knows what the server's form has, and stops for a function that you import and that needs more. It names the function and what it uses. Can `fyrqo dev` on your machine not run a function that the server can, only the call of that function fails.

## Calls at the same time

**A program** answers one call at a time in each of its processes. So one that stops takes no other call with it. There is one process at first, a further one when all are busy, and only one again after half a minute without work. `duoryn.processes` sets the most there can be in the whole server. Without it, it is the number of processors less the tenth that the server leaves free. The [workers](/docs/deployment#capacity) of the server share them, and so do a Rust server and the JavaScript beside it. Each has at least one: on four processors a Rust server has three processes, and four JavaScript workers have four. Up to 1,000 calls wait for a free process, and the next one is an error.

While all processes are busy, short calls are sent before the ones ahead of them have their answer, up to 16 to a process, so that it goes from one to the next without a wait. Short is what lately took so little that all of them together end within 2 milliseconds. When the call ahead stops the process, or takes longer than 20 milliseconds, those behind it go to another process. They have not begun by then, so none runs twice.

A call may take 30 seconds. After that its process ends and the call fails with an error that names the setting. `duoryn.timeLimit` changes it, in milliseconds. With `false` the server waits as long as a call takes, and a program ends one by itself after a day. A call that failed because its process ended is never made again by itself, because the function may have written something already.

```ts title="fyrqo.config.ts"
import { defineConfig } from 'fyrqo/config'

export default defineConfig({
  duoryn: { compiler: 'tools/duoryn.mjs', processes: 4, timeLimit: 5000 },
})
```

**WebAssembly** runs in the thread that calls it. Other requests wait until the result is there, and nothing can stop a function that takes too long.

## When it is worth it

Not for speed alone. The arguments and the result cross as JSON, and one call after the other is faster in JavaScript in all of these. Milliseconds for one call:

| Function | JavaScript | Program | WebAssembly |
| --- | --- | --- | --- |
| Doubles a number | below 0.001 | 0.006 | 0.002 |
| Adds up 1,000 records | 0.001 | 0.10 | 0.14 |
| Adds up 20,000 records | 0.02 | 1.9 | 2.8 |
| Sorts 20,000 records | 1.6 | 5.8 | 6.9 |
| Makes the HTML of a table with 1,000 rows | 0.13 | 0.31 | 0.48 |
| Counts the primes below 200,000 | 7.8 | 18 | 34 |

With many calls at the same time the program has the other processors too. Counting the primes below 20,000 in 64 calls at once took 0.14 ms for each in the program, and 0.39 ms in JavaScript, which does one after the other.

Measured with the same functions in both languages on Bun 1.5.0 and Duoryn 0.9.0, on a laptop with an AMD Ryzen AI 7 350 (16 threads) and up to 14 processes. Node 24 gives the same order. Measure your own function before you move it for speed.

What speaks for a Duoryn function:

- Exact integers, and types that are checked down to the JSON.
- As a program: files, network and databases, with permissions that the code states.
- As a program: work on several processors, while the server goes on with other requests. A long calculation holds up nobody.
- A mistake or an endless loop ends its own process and nothing else.

A very small call is slower in the program than in WebAssembly, because the way over the socket takes longer than the work.

## Limits

- A `.duo` file gives functions, not routes or pages. Fyrqo does not compile TypeScript to Duoryn.
- The arguments of one call to a program take up to 32 MB as JSON, and so does the result.
- As WebAssembly, each file that you import from is a module of its own, which is loaded once per process and takes about 13 MB of memory.
- How deep a function can call itself depends on the form. Both end the call with an error when it is too deep.
- A function takes at most 16 parameters, and none of the type `Bytes` or with a type parameter.
- A file that a `.duo` file uses is found from its own folder, or as a package of the `duoryn.toml` there.
- Deno with single permissions needs `--allow-run` and `--allow-write` for the program, besides those of [the server](/docs/deployment).
