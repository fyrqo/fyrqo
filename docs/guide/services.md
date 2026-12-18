---
title: APIs and services
description: Several services in one repository, each with its own start file, port, host, TLS, runtime and route lists; dev, build and start each, typed calls between them, and an isolation check.
section: Data & server
order: 17
---

# APIs and services

An app is one service by default. `services` splits one repository into several: each has its own routes, hooks and plugins, listens on its own port, builds into a folder of its own and deploys alone. Code they share stays shared; a service may read another's types, never its runtime code.

```ts title="fyrqo.config.ts"
export default defineConfig({
  services: {
    web: { entry: 'src/server.ts' },
    billing: { entry: 'services/billing/server.ts', port: 3101, host: '127.0.0.1', tls: true },
    search: {
      entry: 'services/search/server.ts',
      port: 3102,
      runtime: 'rust',
      routes: { exclude: ['/internal'] },
    },
  },
})
```

```ts title="services/billing/server.ts"
import { defineService } from 'fyrqo/server'
import { audit } from '../../src/lib/audit.ts'

export default defineService({
  routes: './routes', // the default
  hooks: './hooks.ts', // the default
  plugins: [audit()],
  api: { openapi: { enabled: true }, docs: { enabled: true } },
})
```

Without `services`, nothing changes: the app builds into `dist/`, `fyrqo dev` serves it, and no code of this page is in it. [examples/services](https://github.com/fyrqo/fyrqo/tree/main/examples/services) has three services, one built for Rust.

## A service's options

A service is its start file. `defineService()` takes any option of `fyrqo.config.ts` a single app has (`app`, `api`, `server`, `security`, `plugins`, `backend`…), plus its folders:

- **`routes`**, **`hooks`**, **`channels`**, **`jobs`**: from the start file's folder, `./routes`, `./hooks.ts`, `./channels` and `./jobs` by default. `routes` is a folder or `{ dir, ...routes }`, `jobs` is `{ dir, ...jobs }`. `backend.crate` is from there too.
- **Deployment** settings in the config entry take precedence. Set `entry` (the start file), `port`, `host`, `tls`, `runtime`, `routes` (its [include and exclude lists](/docs/api-mode)), `env` (the variables it needs, as [`env`](/docs/server-and-browser-code#env-files)), `hosts` and `isolation` there. The root config owns `services`, `outDir` and `workDir`.
- **Adapters** can differ between services. To build a static site alongside a server, set the static adapter in the site's start file. Other services inherit the root adapter.

```ts title="src/server.ts"
import { staticAdapter } from 'fyrqo/adapters/static'
import { defineService } from 'fyrqo/server'

export default defineService({ adapter: staticAdapter() })
```

Each service's options are the app's (`fyrqo.config.ts`), its start file's over them, and its config entry's over both. Objects merge one level deep: `app: { head }` in a start file keeps the config's `app.lang`. `plugins` add up: the config's run first, then the start file's. At deploy time `--port`, `--host`, `--include`, `--exclude`, `PORT`, `HOST` and the other [server variables](/docs/deployment#where-it-listens) win, as for one app.

Set `backend.crate` in a service entry file when only that service uses a native crate.
`fyrqo sync` collects the service's Rust module declarations and public environment types for
the whole project. A crate in the root config is inherited by other services as well.

## Check and generate

`fyrqo check --json` inspects all service source directories. Use
`fyrqo generate page /reports --service web --dry-run` to preview the destination before writing
a route. The service's route lists still decide whether the build serves it.

## `fyrqo dev`

`fyrqo dev` builds and serves every service, each with its own rebuilds, live updates and error overlay. Services start in declaration order. Put the service you want to use first at the top of the list. It can serve requests while a later service compiles native code. Each service reserves its own host and prefix or port during startup and answers 503 until it starts. A build error opens the error overlay. A service that cannot start responds with 503 while the others keep serving. Each log line starts with the service's name.

By default they share the dev port, one prefix each:

```bash
  fyrqo dev: 3 services

    web at http://localhost:3977/web (and /)
    billing at http://localhost:3977/billing, and for billing.localhost
    search at http://localhost:3977/search
```

- **By prefix**: `/billing/invoices/1` is billing's `/invoices/1`. The prefix is gone from the request it sees; `X-Forwarded-Prefix: /billing` says it was there. Stripping the prefix preserves the host, query parameters and any repeated slashes in the remaining path.
- **By `Host`**: a service with `hosts: ['billing.localhost']` answers every path of a request for that host (`*.localhost` resolves to your machine), with no prefix.
- **The first service** answers what no prefix or host claims, so its pages and assets work at `/`. Another service's pages are best opened by host or on their own port: their links and assets are absolute paths, without the prefix.

`dev: { servicePorts: true }` gives each its own port instead: its `port`, or the dev port for the first one and the next ports for the others.

## `fyrqo build` and `fyrqo start`

`fyrqo build` writes each service into `dist/<name>/`, a build of its own: its server, client files, its adapter's output and a `service.json` naming its runtime. `fyrqo build billing search` builds those. A build is the one-app build: budgets, checks, the Rust compile with `runtime: 'rust'`, the adapter.

`fyrqo start billing` runs a built service, on the TypeScript server or its Rust binary, with the port, host and TLS of its config entry. `fyrqo start` runs every built service, a process each, so one that stops leaves the others running (`--port` is left out there: each keeps its own). `fyrqo routes billing` lists one service's routes.

`fyrqo preview` serves all builds locally, including static ones. `fyrqo preview billing` runs just that service.
A service starts at its configured port, or at the preview port plus its position in the list.
`--port` sets a new starting point for the list. Each listener can move if its port is occupied.
See [ports](/docs/cli#ports) for strict mode and automatic assignment.

From the app's own code, `start()` from `fyrqo/serve` does what `fyrqo start` does:

```ts
import { start } from 'fyrqo/serve'

const billing = await start('billing', { argv: ['--port', '4000'] })
console.log(billing.url)
await billing.stop()
```

A deployment takes `dist/billing/` alone: `bun dist/billing/index.js`, `dist/billing/server/app` for Rust (with `FYRQO_DIST` set to the folder), or the platform's output its adapter wrote. Two services behind one address are routed by your load balancer, by host or path.

## Calls between services

### Two apps with the same paths

When services own different pages at the same URL, each application has its own TypeScript project. Keep `PageProps<'/'>` and `LayoutProps<'/'>` in the application. With a root `tsconfig.json`, run the following for each service after sync.

```sh
bunx fyrqo sync
bunx tsc -p .fyrqo/services/web/tsconfig.json
bunx tsc -p .fyrqo/services/admin/tsconfig.json
```

The projects extend the root compiler options and include local route, layout, job, channel and hook declarations. The combined declarations omit ambiguous keys. A single root type check can therefore report an unknown route for an overlapping path. Previously the first service silently supplied its types to the others. The service-specific HTTP client map remains available across projects.

`fyrqo build web` resolves only the named entries. Run `fyrqo sync` for the full client registry, or `fyrqo build` to check and build everything. A partial build preserves the existing registry. Keep shared contracts in modules that can be imported without starting another service. The runtime and adapter are validated after the target's settings are merged. Use `fyrqo info --json` for service names, output directories, adapters, runtimes and detected Rust crate versions.

`fyrqo dev web` starts that app alone at the root of its port. `fyrqo preview web` serves its build. Use `fyrqo jobs list` to see the built queues and `fyrqo jobs list --service worker` to inspect one. Select the queue explicitly for commands such as `fyrqo jobs retry 123 --service worker` when several services exist.

A full `fyrqo sync`, `fyrqo dev` or `fyrqo build` writes `.fyrqo/types/services.d.ts`: one type per service, of the endpoints it serves. `createClient` is then typed from the same schemas the service validates with:

```ts title="src/routes/api/invoice/[id]/+server.ts"
import { createClient, type Services } from 'fyrqo/client'
import type { Invoice } from '../../../../../services/billing/invoice.ts'

const billing = createClient<Services['billing']>({ baseUrl: process.env.BILLING_URL })

export async function GET(ctx: RequestContext<'/api/invoice/[id]'>) {
  const invoice: Invoice = await billing.get('/invoices/[id]', { params: { id: ctx.params.id } })
  return json(invoice)
}
```

A route a service's lists leave out isn't in its type. The calls are HTTP: each service runs where it's deployed, at the URL you give it. For a service in another repository, see [Other services' APIs](/docs/openapi#other-services-apis).

## Isolation

A service may import shared code and other services' types. Their runtime code it may not: it would run in the wrong deployment, with the wrong config. Each build checks the modules its server bundle imports, and names the chain to the first module of another service:

```
services.web imports services/billing/invoice.ts, service billing's code (isolation):
    src/routes/api/invoice/[id]/+server.ts (web)
    → src/lib/money.ts
    → services/billing/invoice.ts
  Import its types only (`import type`), move what both use into shared code, or call the service over HTTP
  (`createClient<Services['billing']>()`).
```

`isolation: 'warn'` (the default) says it and builds; `'error'` fails the build; `'off'` doesn't check. Set it for every service at the top of the config, or for one in its entry.

What a service owns: its routes, hooks, channels and jobs, its start file, and its start file's folder when no other service is in it and it isn't the app's `src`. Everything else is shared. `import type` is never in a bundle, so it's always allowed.

## Rust

A service with `runtime: 'rust'` builds and runs as a Rust app does ([Rust backend](/docs/rust-backend)): its routes compile to Rust, and its plugins' Rust halves and its crate (`backend.crate`, from its start file's folder) link into its binary. Its hooks, plugins, `onStart` / `onStop`, TLS, `listen` and the admin port behave the same on both runtimes.

## API reference

Each service has its own document and reference page, as [one app's](/docs/openapi#the-reference-page): `/openapi.json` and `/docs/api` of that service. A service with `api.docs` also shows the other services' documents, at `/docs/api/<name>`, with the service switcher. They are the documents of each one's last build; `fyrqo build` builds a page again when another service's document changed during the same build.

<!-- api:start fyrqo/server: defineService, ServiceOptions (generated by scripts/gen-api-docs.ts) -->

### `defineService`

Identity helper that types a service's start file; it keeps each plugin's own types, for `fyrqo sync`.

```ts
function defineService<const P extends readonly Plugin[] = readonly []>(service: ServiceOptions & {
    plugins?: P;
}): ServiceOptions & {
    plugins?: P;
}
```

### `ServiceOptions`

A service's start file (`defineService({ … })`): its routes folder, hooks and plugins, and any other option a
single app has. Folders and files are relative to the start file. The config's entry decides the port, host, TLS,
runtime, route lists and environment.

| Member | Type | What it is |
| --- | --- | --- |
| `routes?` | `string \| (RoutesConfig & { dir?: string; })` | Its routes folder (`'./routes'`, the default), or that and the typed-routes options as `{ dir, … }`. |
| `hooks?` | `string` | Its hooks module (`'./hooks.ts'`), as `src/hooks.ts` is the app's. Default `./hooks` (`.ts` or `.js`). |
| `channels?` | `string` | Its realtime channels' folder. Default `./channels`. |
| `jobs?` | `JobsOptions & { dir?: string; }` | Its background jobs: their folder (`dir`, default `./jobs`) and the queue, as `jobs` in the config. |

<!-- api:end -->

<!-- api:start fyrqo/config: ServiceConfig, Isolation (generated by scripts/gen-api-docs.ts) -->

### `ServiceConfig`

One entry of `services` in the config: the start file, and what the deployment decides.

| Member | Type | What it is |
| --- | --- | --- |
| `entry` | `string` | The start file, from the root (`services/billing/server.ts`): it default-exports `defineService()`. |
| `port?` | `number` | The production server's port. `--port` and `PORT` win at deploy time. |
| `host?` | `string` | The production server's interface. `--host` and `HOST` win at deploy time. |
| `tls?` | `ServerOptions['tls']` | HTTPS, as `server.tls` takes it. |
| `runtime?` | `Runtime` | `ts` or `rust`. `--runtime` and `FYRQO_RUNTIME` win. |
| `routes?` | `RouteLists` | Which of its routes the service serves, as `backend.routes`; `--include` / `--exclude` narrow it at deploy time. |
| `env?` | `EnvConfig` | The variables it reads and needs, as `env` (RFC 0015): set, it replaces the app's per key. |
| `hosts?` | `string[]` | `fyrqo dev` on one port: requests whose `Host` is one of these go to this service, whatever their path. |
| `isolation?` | `Isolation` | This service's isolation check, over the config's `isolation`. |

### `Isolation`

What the isolation check does when a service imports another service's runtime code.

```ts
type Isolation = 'error' | 'warn' | 'off'
```

<!-- api:end -->

<!-- api:start fyrqo/client: Services, ServiceApi (generated by scripts/gen-api-docs.ts) -->

### `Services`

This repository's services (RFC 0031 §3), by the name `services` gives each in the config:
`createClient<Services['billing']>({ baseUrl })`. Filled in by `fyrqo sync` (`.fyrqo/types/services.d.ts`).

```ts
interface Services {
}
```

### `ServiceApi`

One service's endpoints (RFC 0031 §3), by route id: `fyrqo sync` writes each service's routes (`params` and the
`endpoint` module) into `Services`, and this types them as the app's own endpoints are typed, from the same
`route()` schemas the service validates with.

```ts
type ServiceApi<T> = {
    [R in keyof T & string as Get<T[R], 'endpoint'> extends never ? never : R]: ServiceOps<T[R]>;
}
```

<!-- api:end -->

<!-- api:start fyrqo/serve (generated by scripts/gen-api-docs.ts) -->

### Exports of `fyrqo/serve`

| Export | What it does |
| --- | --- |
| `start` | Launches the built service `name` (`dist/<name>/`, from `fyrqo build`) in this process. |

#### `start`

Launches the built service `name` (`dist/<name>/`, from `fyrqo build`) in this process: the TypeScript server with
its `serveOptions`, or its Rust binary. Its port, host and TLS are the config's; `argv` and `PORT` / `HOST` win.

```ts
function start(name: string, options?: StartOptions): Promise<Running>
```

### Types of `fyrqo/serve`

| Type | What it is |
| --- | --- |
| `Running` | A running server, on any host. |
| `StartOptions` | Where `start()` finds the service, and how it is deployed. |

#### `Running`

A running server, on any host.

| Member | Type | What it is |
| --- | --- | --- |
| `url` | `URL` | `http://host:port/`: the first TCP address. |
| `port` | `number` |  |
| `addresses?` | `string[]` | Every address it listens on, with the port each got (`[::]:3000`, `unix:/run/app.sock`). |
| `admin?` | `URL` | The admin listener (`server.admin`), when there is one. |
| `stop` | `(): Promise<void>` | Graceful stop: stop accepting, let in-flight requests and `waitUntil` tasks finish (up to the timeout), then close. |

#### `StartOptions`

Where `start()` finds the service, and how it is deployed.

| Member | Type | What it is |
| --- | --- | --- |
| `dist?` | `string` | The build output holding each service's folder (`dist`), from the working directory. Default `dist`. |
| `argv?` | `readonly string[]` | Deploy-time flags (`--port`, `--host`, `--workers`, `--include`…): they win over the config. Default: none. |

<!-- api:end -->
