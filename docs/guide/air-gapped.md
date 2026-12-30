---
title: Air-gapped installs
description: What needs the network to install, build and run a Fyrqo app, and how to do each from a private npm registry, vendored crates or a proxy.
section: Deploy
order: 10
---

# Air-gapped installs

A built Fyrqo app needs no network: the server makes no outbound call that you didn't configure. Installing
packages does need one, and so do Rust builds. Each can come from a mirror inside your network.

## What needs the network

| Step | Reaches | Inside a closed network |
| --- | --- | --- |
| An explicit HTTPS `--template`, even in a preview | the selected Git host | a reviewed local folder |
| `bun install`, `bun create fyrqo`, package installs in `fyrqo add` | the npm registry | a private registry ([below](#npm-packages)) |
| `fyrqo build --runtime rust`, `rust:` imports, the Rust Worker | crates.io, through Cargo | vendored crates or a crates mirror ([below](#rust-crates)) |
| Builds with `.duo` files or `--runtime duoryn` | nothing | install the [Duoryn compiler](/docs/duoryn#the-compiler) beforehand: Fyrqo never downloads it |
| Rust Worker and `rust:` imports on edge hosts | the `wasm32-unknown-unknown` target and `wasm-bindgen-cli`, installed once | install them from your mirror of the Rust toolchain |
| Deploying to Cloudflare, Vercel or Netlify | that host | not an air-gapped target |
| [`fyrqo deploy`](/docs/blue-green) | Explicit deployments can invoke the operator program or container CLI. The opt-in TCP proxy connects to two configured endpoints. Control and handoff use private Unix sockets | Use `deploy plan` offline. Keep operator assets, verification services and runtime images local |
| [`fyrqo i18n translate` and `pull`](/docs/i18n#optional-drafts) | Only the provider or store you configure for an explicit job | Edit catalogs directly, use `import --file`, or supply a local command. `translate --dry-run` runs locally |
| `fyrqo sync` and `fyrqo dev`, with a URL in [`clients`](/docs/openapi#other-services-apis) | that URL, for the other service's OpenAPI document | a file in the repository. A build reads the copy that `fyrqo sync` kept |
| `fyrqo build` itself | nothing | |
| The built server | nothing, unless you configure it ([below](#at-run-time)) | |

**The build is local.** `fyrqo build` makes no network call of its own. Everything it uses is an npm package you
installed: the image codecs (`@jsquash/*`), the icon renderer (`@resvg/resvg-wasm`), the preview images (`satori`)
and their font (`@fontsource/inter`). Nothing is fetched from a font or icon CDN.

**Your own code can still reach out.** A prerendered page runs its loaders at build time. If a loader fetches from
an API, the build reaches that API.

## npm packages

Point Bun at your registry (Verdaccio, Nexus, Artifactory, …) in `bunfig.toml`:

```toml title="bunfig.toml"
[install]
registry = "https://npm.internal.example/"
```

Bun also reads `registry=` and per-scope registries from `.npmrc`. Then install from the lockfile, so nothing is
resolved again:

```bash
bun install --frozen-lockfile
```

`fyrqo` itself depends on one package, `oxc-parser`. Mirror the packages needed by your selected
features `images`, `icons`, `og`, `cloudflare`, `tauri`. Include `@prismora/elements` for `prismora`,
your chosen schema library and the app's other dependencies. For project additions such as
`fyrqo add adapter cloudflare` or `fyrqo add prismora`, `--no-install` lets you review the manifest
before connecting to a mirror.

**The image doesn't need the registry.** The build output includes the npm packages the server uses
([two exceptions](/docs/containers#what-the-build-cannot-copy)). Build the image where the registry is reachable, then
copy only the image into the closed network. See [Containers & Kubernetes](/docs/containers).

## Rust crates

`fyrqo build --runtime rust` writes a Cargo crate to `.fyrqo/rust` and runs `cargo build` from the folder you run
`fyrqo build` in. Cargo reads its configuration from that folder, so an app-level `.cargo/config.toml` decides
where crates come from. `rust:` imports build `.fyrqo/addon` (Bun and Node) or `.fyrqo/wasm` (edge hosts) the same
way.

**Vendored crates.** On a machine with network, build once so the crates exist. Then copy every crate they need
into the app:

```bash
fyrqo build --runtime rust
cargo vendor --manifest-path .fyrqo/rust/Cargo.toml vendor/crates
# with `rust:` imports, add: --sync .fyrqo/addon/Cargo.toml
```

`cargo vendor` prints the configuration that uses them. Commit it with `vendor/crates`:

```toml title=".cargo/config.toml"
[source.crates-io]
replace-with = "vendored-sources"

[source.vendored-sources]
directory = "vendor/crates"
```

**A crates mirror** works the same way, with your registry in place of the folder:

```toml title=".cargo/config.toml"
[source.crates-io]
replace-with = "internal"

[source.internal]
registry = "sparse+https://crates.internal.example/index/"
```

Build with `CARGO_NET_OFFLINE=true`. A crate missing from the vendor folder then fails the build, instead of
sending Cargo to the network:

```bash
CARGO_NET_OFFLINE=true fyrqo build --runtime rust
```

The generated crate pins the `fyrqo` and `fyrqo-server` crates to the exact version of the `fyrqo` package. Vendor
again after an upgrade. To build against a local copy of those two crates instead, set `rust.fyrqo` to the
`crates` folder of a Fyrqo checkout. Their own dependencies still come from vendoring or your mirror.

## Proxies

If the network is reached through a proxy, not cut off, both tools use the usual variables:

```bash
HTTPS_PROXY=http://proxy.internal.example:3128 NO_PROXY=.internal.example bun install --frozen-lockfile
```

Cargo reads `HTTPS_PROXY` too, or `http.proxy` in `.cargo/config.toml`.

## At run time

The server connects out in four cases, all yours to configure:

- **`telemetry()`** sends spans and metrics to the OpenTelemetry collector you name. Keep the collector inside
  the network, next to the app.
- **`fetch` and `fetchPublic` in your server code** (loaders, actions, endpoints, hooks) reaches the URLs it is given, on both
  runtimes. [`server.fetch.allow`](/docs/rust-backend#outbound-http) limits the hosts it may reach, redirects
  included: list your internal services, and a call anywhere else fails.
- **`security.report: 'https://…'`** posts [change reports](/docs/security#change-reports) to the URL you name,
  through the same `fetch`. `true` sends them to your hook or the console instead.
- **`cache({ cdn })`**, when you list it, purges that host's CDN by tag when `revalidateTag()` runs (Cloudflare, Vercel,
  Netlify). It goes through the same `fetch`. Without it nothing is purged. See
  [Purging the CDN by tag](/docs/caching#purging-the-cdn-by-tag).

Nothing else connects anywhere. No telemetry, no update checks, no license checks, no fonts or scripts from a CDN.

By default, the browser only contacts the app’s server for the following features.

- client navigation and prefetching;
- realtime channels, including [WebTransport](/docs/realtime#webtransport) when selected,
- switching to the same page in another locale;
- the service worker of a [PWA](/docs/pwa).

The [typed API client](/docs/openapi#typed-client) and the [Connect client](/docs/grpc)
call the origin you give them. WebRTC peers can use the ICE servers you pass to `peer()`.
The default list is empty.

A test (`scripts/network.test.ts`) keeps this true. It parses the source of the `fyrqo` package and the server
crates, and lists every place that can open a connection. A new one fails the test until it is reviewed and added
with a reason.
