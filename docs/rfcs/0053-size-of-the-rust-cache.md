# RFC 0053: A limit on the folder of the Rust builds

- Start date: 2026-12-30
- Author(s): axxra
- Status: implemented (2026-12-30; accepted on 2026-12-30, the founder asked that no dead weight piles up)

## Summary

All apps on a machine share one folder for their Rust builds, `~/.cache/fyrqo/cargo-target`. It gets a limit,
`rust.cacheBytes`, 10 GiB by default. After a build that finds it larger, what no build has used for the longest time is
removed.

## Motivation

The folder is shared so that a crate is compiled once for all apps. Cargo never removes anything from it. Each app, each
version of a crate, each profile and each target adds to it. On a machine on which Fyrqo itself is developed it had 52 GB
after five days, most of it from apps that no longer existed. Nobody looks there, and a full disk stops everything.

## Design

**What is in use.** Cargo is asked to say what it did in a form for programs (`--message-format=json-render-diagnostics`;
errors are printed as before). It names each unit that a build used, also those that were ready. Fyrqo sets the time of
their folders to now. So no list has to be kept, and builds that run at once can't damage one.

**What goes.** Units, the results of apps with their crate, and the folders for incremental builds, the one that was used
the longest time ago first, until the rest fits. What was used within the last hour stays, even when it is too large by
itself. A crate that is missing later is compiled again.

**When.** After a build, at most once an hour.

**Builds beside it.** A build puts a note into the folder and looks whether one cleans; who cleans does the same the other
way round. A build waits until the old units are renamed, which takes milliseconds. They are deleted after that. While a
build runs, nothing is removed.

**Whose folder.** A `rust.targetDir` of the app's own may have more than Fyrqo's builds in it. It is left alone, unless
the app sets `rust.cacheBytes` too. `0` turns it off.

An older Cargo has other folders, which do not say what belongs together. Nothing is removed there.

## Drawbacks

- An app that nobody has built for long compiles its crates again.
- Looking through the folder takes some tenths of a second, once an hour.

## Alternatives

- **An age instead of a size.** The 52 GB were five days old.
- **`cargo clean`.** It knows the crates of one app, not those of apps that are gone.
- **A folder for each app.** Every crate would be compiled for every app.
