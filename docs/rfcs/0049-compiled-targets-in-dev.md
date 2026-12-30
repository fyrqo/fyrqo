# RFC 0049: Compiled targets in development

- Start date: 2026-12-29
- Author(s): axxra
- Status: implemented (2026-12-30; accepted by the founder on 2026-12-29)

## Summary

`fyrqo dev` says what of an app would stay JavaScript on a server in Duoryn and in Rust, whatever the app runs on. It
can also run the app on the runtime that the app is built for.

## Motivation

An app is written against TypeScript on Bun, and the first build for another runtime tells what has no form there. By
then the code is written. The founder asked for the rules of the compiled targets during development, and for a choice
of the runtime that development uses.

Duoryn's rules are the stricter ones for types, but code that follows them can still have no form in Rust, and the other
way round. So one target can't stand for the other, and both are checked.

## Design

### 1. The check

After a build that is good, `fyrqo dev` waits for `DEV_TARGETS_DELAY` and then runs the compilers of both targets over
the app in a process of its own with a low priority. No answer and no reload waits for it. The next save ends a check
that still runs.

The check reads the app as a build does, up to the generated program. It never runs cargo, and the Duoryn compiler only for
an app's own `.duo` files, which development compiles anyway. The Duoryn side needs TypeScript 7.1 or later in the project, as a build does. Where it
is missing, one line says so.

- The first check says how much there is: `stays JavaScript: 3 on Duoryn, 1 on Rust`.
- A later one says only what is new, with its place and reason. A line that only moved is not new.
- `fyrqo check --targets` lists everything, and `--json` gives it to tools.

These are notes, never errors: what has no form runs as JavaScript beside the compiled server and answers the same.

`dev.targets` lists the targets. It is `['duoryn', 'rust']` by default, and `[]` checks none.

### 2. Development on the chosen runtime

`backend.runtime` and `--runtime` already choose the runtime of a build. `fyrqo dev` follows them: the app's bundles are
made by Bun as always, and the server is the compiled one. After a save the app's JavaScript answers at once, and the
compiled server from when it is made until the next save. Both send the same, so no page is older than the code. (Amended
2026-12-30: at first the last compiled server was to answer meanwhile, which would have shown old pages after a save.)
The header `x-fyrqo-runtime` says who has answered. Where the system has no compiler for the runtime, dev says so and uses
Bun. Without a choice it is Bun, and `fyrqo dev --runtime ts` leaves the choice of the config aside.

## Drawbacks

A check takes processor time after each save. It has a low priority and ends with the next save.

## Alternatives

- Duoryn as the runtime of every app during development. There is no native Duoryn for macOS and Windows, a compile is
  slower than a reload, and it would still say nothing about Rust.
- The notes as errors. An app may keep JavaScript on purpose.

## Unresolved questions

- Whether a project without a choice should get its runtime from the place that it is deployed to.
