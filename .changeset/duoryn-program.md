---
"fyrqo": minor
---

Experimental: the functions of `.duo` files run in a program beside the server where Duoryn has a native form: on Linux with an x86-64 processor (`linux-x64`, also Alpine), for Bun, Node and Deno. The server starts it with the first call, talks to it over a local socket and ends it with itself. Its functions may use files, the network and databases, and run at the same time as the server and each other. `duoryn.processes` sets how many processes there are at most in the whole server, `duoryn.timeLimit` how long a call may take (30 seconds without it). Everywhere else, and in islands, the functions run as WebAssembly as before, with the same results. The build picks the form and prints it for each file, such as `lib/prices.duo: program (linux-x64)`. It stops for a function that needs what the server's form has not, and names the function and what it needs.

Changes (Languages): on `linux-x64` with Bun, Node and Deno, the build writes one file `fyrqo-duoryn` next to the server's code, and no `.wasm` files for the server.

**What to do:** copy the output folder with its file permissions, because the server has to start that file. The server needs a temporary folder that it can write to. Deno with single permissions needs `--allow-run` and `--allow-write` too.

Changes (Languages): on `linux-x64` with Bun, Node and Deno, a call no longer holds up the server's own thread. One that takes longer than `duoryn.timeLimit` fails with an error that names the setting, where an endless loop stopped the server before. A mistake in a function still fails its call with a `DuorynError` whose `failed` is `true`. It now ends the process it ran in, and the calls in other processes go on.

**What to do:** set `duoryn.timeLimit` when a call may take longer than 30 seconds.
