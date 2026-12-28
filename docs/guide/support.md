---
title: Support policy
description: Which Fyrqo versions get fixes and security fixes, how breaking changes and deprecations are handled, the security response targets, and the runtimes and browsers each release is tested on.
section: Project
order: 4
---

# Support policy

Fyrqo ships two npm packages, `fyrqo` and `create-fyrqo`, each with its own version. The Rust crates (`fyrqo`,
`fyrqo-server`, `fyrqo-macros`, `fyrqo-worker`, `fyrqo-tauri`) follow `fyrqo`'s version.

## Versions

Versions follow [semver](https://semver.org).

- **Before 1.0:** a minor version may change APIs. Each change comes with a changeset and migration notes in the
  changelog.
- **From 1.0:** only a major version breaks an API. Each major comes with migration notes and, where the change can
  be made by a tool, a codemod in `fyrqo migrate` (as `fyrqo migrate one-package` did for the move to one package).

## Supported versions

| Version | Bug fixes | Security fixes |
| --- | --- | --- |
| The latest `0.x` minor | yes | yes |
| Older `0.x` minors | no | no |

Before 1.0, a fix lands in the next release of the latest minor. Upgrade to the latest minor to get it.

From 1.0, each major gets 18 months of long-term support (LTS) with security fixes.
The window starts with that major's first stable release. A subsequent minor or patch leaves
the end date unchanged. During the window, install the latest maintenance release of that
major to receive its security fixes. The LTS commitment covers security fixes. It does not
promise feature backports or extend independent support periods for browsers, runtimes or hosts.
Before the window ends, plan an upgrade to a supported major.

## Deprecations

A deprecated API warns in development (`fyrqo dev`) for at least one minor version before it is removed. The
changelog says what replaces it.

## Security response

Report a vulnerability privately, as [SECURITY.md](https://github.com/fyrqo/fyrqo/blob/main/SECURITY.md) explains:
not in a public issue.

| Step | Target |
| --- | --- |
| Acknowledgement of a report | 2 business days |
| Fix or mitigation of a critical issue | 7 days |
| Disclosure | a GitHub security advisory, with a CVE id on request |

Reporters are credited in the advisory, unless they prefer otherwise.

## Runtimes

Supported means tested in CI, on every pull request that touches the code a runtime runs:

| Runtime | Versions | What CI runs |
| --- | --- | --- |
| Bun | 1.4.5 and later (`engines` of `fyrqo`) | the latest Bun release: the build, the unit tests and the Bun server; 1.4.5: the unit tests |
| Node | 22 | the Node adapter, and the hosts that run on Node (Netlify, AWS Lambda) |
| Deno | 2 | the Deno adapter, on the latest 2.x |
| Rust | stable; the crates declare 1.89 as their minimum (`fyrqo-worker`: 1.91) | the crates and the Rust runtime on the latest stable Rust |
| Browsers | Baseline Widely available | the browser tests, in Chrome; browser extensions in Firefox too |

Other versions may work (the Node adapter's output runs on Node 20 and later), but aren't tested. CI doesn't build
the crates with their minimum Rust version.

Dropping a runtime version from this table is a breaking change.

### Hosts

| Host | State | What CI runs |
| --- | --- | --- |
| Bun, Node, Deno, static hosts | supported | the example apps, started as the guide says, and their answers compared with the last release's |
| Rust server | experimental | the same, and a comparison with the answers of the TypeScript runtime |
| Duoryn server | experimental | the example apps' endpoints and pages through it, with Bun and with Rust behind it |
| Browser extension | experimental | an extension with every kind of page, in Chrome and Firefox on Linux |
| Cloudflare | experimental | the same, in Cloudflare's local runtime |
| Vercel, Netlify, AWS Lambda | experimental | the output of the build, and calls of its function |

Experimental means that some rare cases still behave differently there, or that the tests don't run on the host
itself. Try your app on it before you rely on it.

## Benchmark evidence

Affected pull requests publish reactivity, server and capacity comparisons in the CI run's
job summaries. Signed-in readers can download the `bench-reactivity-<attempt>` and
`bench-server-<attempt>` artifacts while retained. Compare each extracted JSON file's SHA-256
with its job summary. Reports include the tested commits, tool versions, machine details,
raw samples and verdicts. Capacity uses a stable release tag as its baseline.
The [benchmark guide](https://github.com/fyrqo/fyrqo/blob/main/benchmarks/README.md#ci-reports)
shows how to recalculate results offline or rerun the comparison on the tested checkout.
