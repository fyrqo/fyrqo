# RFC 0057: Origins from the host

- Start date: 2026-12-31
- Author(s): axxra
- Status: implemented (2027-01-01; accepted on 2026-12-31)

## Summary

`cors({ origins, originsEnv: 'APP_ORIGINS' })` names a variable of the host. Where it is set, its origins take the place of
those in the config.

## Motivation

The origins that may call an API belong to the place it runs at, not to its code. With a list in the config alone, a trial
at another address needs a build of its own, and what was tried is not what goes live.

## Design

- The value is a list of origins separated by commas or white space. It **replaces** `origins`: a trial does not let the
  pages of the live site in unless it names them. A variable that is empty or missing leaves `origins` as it is.
- It holds wherever `origins` does: answers, preflights, the check of forms from other sites, channels, and `rules.cors` of
  a path, a layout, a route or a method.
- The values keep the rules of `origins`: each is an origin, and `*` does not go with `credentials`. A server with a wrong
  value does not start. A Worker, which has no start of its own, lets nobody in and says why in its log.
- `origins` may be an empty list when `originsEnv` is there. Nobody is let in until the host names somebody.
- The variable is read as `session.secretEnv` is: a binding of the platform, else a variable of the process.

## Alternatives

- `origins: { env: 'APP_ORIGINS' }`, as in the first idea: it changes the type of an option that plugins and tests read, and
  has no place for the list that holds without the variable.
- Reading `process.env` in `fyrqo.config.ts`: that is the value at build time.

## Runtimes

The same on the JavaScript, Rust and Duoryn servers.
