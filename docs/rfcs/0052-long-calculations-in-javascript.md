# RFC 0052: Long calculations beside a JavaScript server

- Start date: 2026-12-30
- Author(s): axxra
- Status: implemented (2026-12-30; accepted on 2026-12-30, the founder asked that nothing blocks other requests, in any language)

## Summary

On Bun, Node and Deno, a server with several workers answers a route that calculates for long in processes of their own.
The other requests of a worker no longer wait for it. On a Rust server and one in Duoryn what is compiled does not wait
since 0.34. The code beside them that stays JavaScript gets this too.

## Motivation

A JavaScript process has one thread for all of its requests. With 16 connections that always ask for a calculation of
100 ms, each worker holds some of them, and every other request of that worker waits for them. In a test with bare
servers, 304 small answers a second were left. With the calculations in processes of their own it was
185,497. The system shares the processors between processes; nothing shares a thread between requests.

## Design

**When.** Only where a server has more than one worker. Its state is split between processes there already, and the
start says so. A server with one process stays one. So does an app whose memory reaches its own clients or jobs only
(`channels`, `sse` and `jobs` in the list of what each process keeps). It follows the looks of `server.reserve`, so a
reserve of 0 turns it off too.

**What it costs others.** Nothing until the event loop of a worker is late: one comparison for each request.

**Suspicion.** `server.reserve` measures how late the loop is. After a late look the worker notes for ten seconds which
routes it answers. When another look is late, those of the time before it are suspects. The looks do not come in an even
beat: calculations have one too, and each look could come at the same moment of one.

**Trial.** The next request of a suspect goes to a process beside the workers, over a Unix socket. There it runs
alone, so that its time is its own, and the answer says how much processor time it took. A trial that waits for longer
than a second lets others run beside it, and clears its route: a long wait is no long calculation.

**Verdict.** A route that took ten milliseconds or more stays there. Another one is left alone for some minutes.
A route that stays there and has given twenty quick answers in a row comes back.

**The processes.** The first starts with the first suspect, and another when all that run are at work, up to one for each
worker. They have a lower priority, so that small answers come first. They end when nobody has asked them for a while.
On Deno they are threads of the same process, with the priority of the workers. `server.reserve` counts only what the
workers use while there are such threads: else the calculations would look like a full server.

**What is handed on.** The whole request, before any hook has run: method, address, headers, body, and who asks. Its
answer comes back as a stream. A visitor who leaves ends it there too. WebSockets and channels stay.

**Behind a server in Duoryn.** The program passes a request on to a worker, which hands it on in the same way, together
with what the program has done already: the counts of rate limits, and what the action of a page came to. With four
workers, 16 connections that ask for 100 ms each left 169 of 28,000 small JavaScript answers a second. Now it is 19,300.

**Beside a Rust server.** Its processes run single functions as well as whole routes, each by its name. A process says
which calls it had when it was held. The server sends the next call of each to a process apart, which measures it alone
and says what it found. Such processes start and end as above. A call is sent once, so one whose process ends fails, as
with every process beside the server. An app that says how many processes run its JavaScript (`backend.processes`) gets
no further ones, and neither does a server with one processor: there the app may keep its state in one process. On four
processors, 16 connections that ask for 75 ms each left 93 of 69,000 small JavaScript answers a second. Now it is 20,800.

**When such a process ends.** A request whose method is safe is answered by the worker itself. Another one gets a 503
with `Retry-After`, as nobody knows how far it came.

`server.aside: false` turns it off.

## Drawbacks

- Each process beside the workers has the memory of a worker, while there are long calculations.
- What a route keeps in the memory of its process is kept once more, as with each worker.

## Alternatives

- **More workers than processors.** Measured: connections stay with their process, so some of them always wait.
- **Threads.** The app would be loaded in each of them too, and messages between threads copy the request twice.
- **The app says which route is long.** It has to know, and it changes with the data. Rust and Duoryn need no such word.
