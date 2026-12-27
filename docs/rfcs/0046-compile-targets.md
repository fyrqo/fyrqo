# RFC 0046: Compile targets, their rules, and the JavaScript that stays

- Start date: 2026-12-26
- Author(s): axxra
- Status: accepted by the founder on 2026-12-26, built step by step (see the [tracker](tracker.json))

## Summary

One TypeScript app compiles to JavaScript, to Rust or, later, to Duoryn. Each target has one list of rules that says
what compiles for it. What does not compile stays JavaScript and runs beside the compiled program, where the host can do
that. A check says for each npm package whether it can be compiled too.

This extends [RFC 0030](0030-language-targets.md), which names the targets. It adds no other language.

## Motivation

Today one import of an npm package on the server stops a Rust build. The app then has to go without the package or
without Rust. And what the Rust build accepts is written in some 220 places of the compiler and once more by hand in the
guide. A second compiled target would double both.

## Detailed design

### 1. Who compiles what

| Files | Compiled by | Into |
| --- | --- | --- |
| `.ts`, `.tsx` | Fyrqo | JavaScript, or source of the target language |
| `.rs` | Cargo | the same Rust program as the app's compiled TypeScript |
| `.duo` | Duoryn | the same Duoryn program as the app's compiled TypeScript |

Rust is never compiled to Duoryn, nor the other way round. Languages meet at function calls that pass plain data: what
JSON can hold.

### 2. Choosing the target

`backend.runtime`, or `runtime` of a named service, is `ts`, `rust` or, once it is built, `duoryn`. `--runtime` and
`FYRQO_RUNTIME` win. This is what exists. A target that is not built yet is refused, as RFC 0030 says.

The host decides the form:

| Host | JavaScript | Rust | Duoryn |
| --- | --- | --- | --- |
| Browser, Cloudflare | runs there | `.wasm` | `.wasm`, or in a Rust Worker, for functions that only calculate |
| Server or container, `ts` | Bun, Node, Deno | `.node` | a program of its own |
| Server or container, `rust` or `duoryn` | Bun beside the program, when some is left | native | native, Linux x86-64 |
| Desktop, mobile | the web view, no server JavaScript | native | in the Rust program, for functions that only calculate |

A target and a host that don't fit stop the build, with the ones that do.

#### One table

Where the functions of a language run is written in one place, `packages/fyrqo/src/cli/languages`. Each language has one
entry: what its imports begin with, its forms on each host (the best one first) or the reason why there is none, and
the systems that it has a native form for. The build, the choice, the line that names it, the error for a misfit and
the tables of the guide read the entry and know no language by name. A further language is one more entry and its
part of the compiler. It is no interface for others.

The forms are: in the process of the server (`.node`, or compiled in), WebAssembly written as Rust source and compiled into the
server, a program of its own beside the server, WebAssembly in
the JavaScript that calls it, and WebAssembly in the JavaScript beside a Rust server. The first one that the host, the
system and the building machine have is taken. An entry says whether it was tried: a real build ran on such a system and
gave the right results. A form that was not tried is taken only when there is no other.

#### The system

`backend.system`, `system` of a named service, or `--system`, which wins, names what the server runs on: `linux-x64`,
`linux-arm64`, both with `-musl`, `macos-x64`, `macos-arm64`, `windows-x64` and `windows-arm64`. Without it, it is the
system of the host when that has only one, else of the machine that builds. A host without a system to choose
(Cloudflare, Vercel, static pages, the browser) refuses the setting. Fyrqo compiles for another system with the
tools that are installed, and installs none. A build for another system is not started on the building machine: no
preview, and no pages made by the program.

#### Inside a compiled server

A Rust program can't link a Duoryn library, but Duoryn compiles one to WebAssembly, and WebAssembly is small enough to be
written as Rust source: one Rust function for each of its functions, with the same locals, blocks and numbers
(`packages/fyrqo/src/compiler/wasm`). The Rust compiler optimizes it with the rest of the program, for every system it
has. An engine in the program would need megabytes and a compiler at run time, or be many times slower as an interpreter.
A module with an instruction that the translation doesn't know gets one of the other forms.

The code has no `unsafe` of its own. Each access to the memory is checked against its size, each turn of a loop counts
towards a look at the clock, and each function asks for room on the stack. A mistake is an error value that goes up through
the calls. So a function can end its own call and nothing else, and the server can stop it at any time. What it asks the
system for is answered by the server (`crates/fyrqo/src/wasm/host.rs`): the clock, random bytes, memory and its output.

A call begins on the thread of its request, since most are over before another thread would have them. After a millisecond
it is stopped and begins again on a thread for long calls. That is allowed because it can't have changed anything outside of
its memory. For the same reason a function that needs more than that, such as a file, has the program below.

#### A program beside the server

Duoryn's native programs can't be loaded into another process, so its functions run in a program that the server starts, with
the socket and the frames of [section 4](#4-what-happens-to-refused-code). It is made of all `.duo` files that the
server imports and a generated main. A Rust server calls it from its compiled code, so that no Bun runs for it. One process has one call at a time: a stop, an endless loop or a leak is the end of that
process and of that call only. The server starts one process with the first call, more when all are busy up to
`duoryn.processes`, and ends those that have had no work for a while. A call has `duoryn.timeLimit` milliseconds, and the
program sets itself a slightly longer limit, so it does not outlive a server that was killed. A call that has
begun is never made again, because a function may have written something.

While all processes are busy, short calls go to a process before it has answered the ones ahead of them. It works in their
order. So when it ends, the first one without an answer is the one it had, and those behind it go to another process. They
also do when the one ahead takes long, without a word from the program, which can't give one then: the server writes that it
takes them back and looks for an answer after that, and the program writes an answer and reads after that, before it begins
a call. One of the two sees what the other wrote. The answers have a connection of their own, because a JavaScript runtime
closes one that it can't write to, together with what had arrived there.

### 3. The rules of a target

A target has one list. A rule has an id, what it is about, an example, and its state:

- **compiled**: gives the same result as JavaScript
- **warned**: compiled, and the build says something about it (`any` on Rust)
- **refused**: not compiled, with the reason and what to write instead

The compiler takes the text of an error from the list and can refuse nothing that has no rule. A test compiles the
example of each rule and fails when the outcome is not the state in the list. The table in the guide is generated. So a
target that learns something needs its translation, one changed state and nothing else.

`any` is **refused** on Duoryn, which has no value without a type.

### 4. What happens to refused code

On a server or in a container it stays JavaScript. The unit is the smallest one that keeps the result the same:

1. **An expression**, `marked(post.body)`, in code that can wait for it. The values that it uses are passed.
2. **A function**, when its arguments and its result are plain data and the code that calls it can wait for the answer.
   The program calls it over a local socket.
3. **Otherwise the function that calls it**, by the same rule, and so on upwards.
4. **At the top, the handler.** One method of an endpoint, a loader or an action that holds such code runs in the
   JavaScript beside the program, which passes the request on.

The app looks the same from outside in each case. Every value is checked when it crosses: one that is not plain data is an
error that names it, never a changed value. A function that declares its result type in plain types has its answer
checked against that type.

The build prints what stayed, with file, line and reason. `backend.javascript: 'refuse'` stops the build instead, for an
app that must not need Bun. The default is `'beside'`. With nothing left, the output is what it is today: one program and
no Bun.

Where no JavaScript can run beside the program, refused code stops the build as today: desktop, mobile and the Rust
Worker. The error says so.

Three things need care, and an app that would behave differently is refused with a reason:

- **State.** Two processes have two memories. `ctx.kv` in memory, rate limits, live channels and stores of one process
  belong to the program. JavaScript asks the program for them over the same socket.
- **Failures.** The program starts Bun, waits until it answers, and starts it again when it ends. Until then those routes
  answer 503, and readiness says no.
- **Access.** The socket is a file only the app's user can open. Hooks run once, in the program, before a request is
  passed on.

An island whose HTML the target can't make is sent without it, as today.

**The first version** had units 1 to 3. An answer is checked to be plain data, and not yet against the declared type: as
on the TypeScript runtime, a type that says something else than the function gives is not noticed.

**Unit 4 is a handler**, not all of a route: one method of an endpoint, a loader or an action. It is the smallest unit
that gets the request, and the one that can be exact. The program does everything around it as for a compiled one, so
hooks, guards, limits, conditional requests, error pages and logs have one implementation. Passing the request on to the
whole JavaScript server would run the hooks again, or that server would have to be told to leave them out.

- The request and what hooks have put into it cross as one frame, bodies follow piece by piece, and either side asks for
  more when it has read what it got. The context there is the TypeScript runtime's own, on stores that ask the program.
- The session, `ctx.locals` and cookies are copies. What the handler does to them is told to the program in order, before
  its answer. Loaders of one page run at once, so the build stops where one that stays and another one use the same of
  these and one changes it.
- A database that both sides could open is asked for through the program too (`ctx.db`): one pool, one place for its
  limits, and SQLite in memory is one database. A transaction would hold a connection for a process that can end in the
  middle of it, so it is refused. A client that a package makes itself is in the JavaScript alone.
- A page's own function, hooks, guards, channels and jobs do not stay as a whole. They call pieces that do.

### 5. npm packages

A package stays JavaScript unless the check says that it compiles. It compiles when all of these hold:

- it ships the TypeScript source of what the app imports (type declarations are not source)
- the source compiles by the rules of the target
- so does every package it imports

There is no close enough: a package with one refused line stays JavaScript as a whole.

`fyrqo packages` checks the packages of the app and those they use, and writes `fyrqo.packages.json`: for each package its
version and, for each target, `compiled` or `javascript` with the reason. `fyrqo packages <name>` and `--target` narrow
it. `--check` writes nothing and fails when the file is out of date.

- The file is sorted and has no dates, paths or names of a machine. The same lockfile and the same Fyrqo give the same
  bytes. It is made to be committed.
- `fyrqo add` and `fyrqo build` keep it up to date in an app that has one. Every run reads all packages: that takes less
  than a tenth of a second for 84 of them, and an answer kept from before could be wrong.
- `backend.packages: { name: 'javascript' }` keeps a package JavaScript whatever the check says.
- An app that never builds for a compiled target has no such file.
- For a package that stays, the report names what Fyrqo has built in for the same job, where there is something.

The check reads packages and runs none of their code.

### 6. One form between TypeScript and the targets

The compiler reads the syntax tree and writes Rust in one step. Before a second language it is split: from TypeScript to
one description with types, and from there to each language. The Rust that comes out must stay the same to the byte.

The check of a JSON Schema has such a form too. The build makes a node of each part of a schema, with its types, limits,
fields and defaults and with every message finished, and each target prints functions from the nodes. A `$ref` is the node
it leads to, and `allOf`, `anyOf`, `oneOf` and `not` name the nodes that look at the same value. Two kinds of schemas are
not printed and stay with the interpreter, which remembers what it has checked: those that contain themselves, and those
whose branches lead to the same `$ref` on one level after another, where a printed check would do the same work again and
again. A value gets no more printed checks than its schema has parts.

### 7. Duoryn

It comes in three steps, each usable alone: functions in the app's own `.duo` files, called as `rust:` functions are;
then functions of the app compiled from TypeScript; then whole apps. The target stays marked experimental, and the guide
names its limits: native programs on Linux x86-64 only, no network or files as `.wasm`, and what its own documentation says
about where not to use it.

Differences the compiler has to handle or refuse: integers stop at an overflow (numbers of JavaScript are floats), text is
UTF-8 with lengths in bytes, values are copied, and there are no functions as values and no exceptions.

## Order

1. This document.
2. The rules of Rust as a list. No result changes.
3. `fyrqo packages`, as a report. No build changes.
4. JavaScript beside a Rust program.
5. Functions in `.duo` files.
6. The form between TypeScript and the targets.
7. TypeScript functions to Duoryn.
8. Whole apps on Duoryn.
9. Builds use the packages that compile.

## Proof

The programs that compare TypeScript with Rust today run for each target and must give the same answers. Size, memory,
start and throughput are measured before and after each step. An app that builds for Rust today builds to the same program
after steps 2, 3 and 6.

## Cost

- Client runtime: none.
- A route that stays JavaScript costs what the JavaScript server costs, plus a pass over a local socket, plus Bun's
  memory. The build says so where it lists what stayed.
- Maintenance: one list and one set of examples for each target.

## Alternatives

- **Refuse everything that doesn't compile** (today). Simple, and it keeps apps with one npm package off Rust.
- **A JavaScript engine inside the program.** One process, but another engine than the app was developed on, without
  Bun's or Node's modules, and larger programs for everybody.
- **Translate the JavaScript a package ships.** It has no types, so the result could differ without a word.
- **Mark by hand what stays JavaScript.** One more thing to learn, and wrong after the next change.

## Adoption

Nothing breaks. A Rust app that builds today has nothing that stays, so it changes in nothing. `portable: true` keeps its
meaning: the code compiles, or the check fails.

## Unresolved questions

- How a stream crosses from a JavaScript route through the program without being held back (step 4).
- Whether the checker of TypeScript can run inside a build at a bearable cost (step 6).
