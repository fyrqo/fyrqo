---
title: APIs and services
description: Several services in one repository, with shared defaults, optional start files and per-app routing, plugins, CORS and localization. Select apps for development, preview and production.
section: Data & server
order: 17
---

# APIs and services

An app is one service by default. Use `services` to define several named apps. Each has its own routes, hooks, plugins, production port and build output. Code they share stays shared; a service may read another's types, never its runtime code.

## Named apps in one config

Set common options once. Select routes and override the options that differ inside each app.
This example shares `src/routes` and builds three independent deployments. Started together, they listen
on ports 3000, 3001 and 3002: see [the start](#fyrqo-build-and-fyrqo-start).

```ts title="fyrqo.config.ts"
import { defineConfig } from 'fyrqo/config'
import { cors } from 'fyrqo/plugins'

export default defineConfig({
  defaultService: 'web',
  i18n: { source: 'en', locales: ['en', 'fr'] },
  services: {
    web: { routes: { exclude: ['/admin', '/api'] } },
    admin: {
      routes: { include: ['/admin'], exclude: ['/admin/internal'] },
      i18n: { locales: ['en'] },
    },
    api: {
      routes: { include: ['/api'] },
      plugins: [cors({ origins: ['https://app.example.com'] })],
      i18n: false,
    },
  },
})
```

The short `routes` form and `backend.routes` configure the same [route filter](/docs/api-mode).
Use one form per app. Each supplied list replaces the inherited list of that name.
The lists decide about the shared `src/channels` too. For a channel `ops` of the admin pages, add
`/_fyrqo/ch/ops` to the `exclude` list of `web` and to the `include` list of `admin`.
Global plugins run first. Put app-specific `plugins` alongside `routes`.
An inline app inherits the root source directory. Its catalogs default to a subdirectory
named for the app under the shared catalog directory. Set `i18n.dir` on an app to choose
a path explicitly. Use `fyrqo i18n status --service web` to inspect just that app.

Services with a start file of their own share the catalogs of the root, unless one sets `i18n.dir`. In a shared catalog
each service only adds its texts: a build of one cannot know whether another still uses a text, so none is marked as
obsolete. `fyrqo i18n prune` and the marks work for a service with a folder of its own.

## Shared jobs

Apps with one source folder have its `src/jobs` in common. Every app can send these jobs, and what an app
sends runs in that app. The schedules run in one app: the first in the config. An app without a server of
its own (a static site, Cloudflare Pages) and one with `server: { jobs: 'off' }` are passed over. To choose
another app, set `server.jobs` there:

```ts title="fyrqo.config.ts"
export default defineConfig({
  services: {
    web: { routes: { exclude: ['/api'] } },
    api: { routes: { include: ['/api'] }, server: { jobs: 'on' } }, // the schedules run here
  },
})
```

`fyrqo build`, `fyrqo dev` and `fyrqo start` say which app it is. The build decides it, so also choose another app
when you start the first one with `--jobs off`. With one [queue](/docs/jobs#drivers) for all
apps (`jobs.driver: 'database'` and the same `data.db`), each of them takes jobs from it, and a run of a
schedule still happens once. For jobs of its own, give an app a folder with
[`jobs.dir`](#a-services-options).

Apps with folders of their own can have a job of the same name, and one queue for all of them. Each app runs
its own: in the queue, the name of such a job has the app in front (`billing/cleanup`), as `ctx.jobs.failed()`
of another app shows it. Fyrqo knows of the one queue when the apps have the same `data.db`, or the same
`src/hooks.ts` with your own driver. When each app has a hooks file for your database, give the jobs different
names. Do that too for jobs that you send with a `key` from several Workers with `cloudflare-queues` and one KV
namespace. The key is kept there, and one app's job would take the place of another's.

That name changes when a second app gets a job `cleanup`, when that app no longer has it, and when you rename the
app in front. Servers of the old version go on with the jobs that wait under the old name. The new ones leave them
alone, since nobody can tell which app sent them. A dead letter from the time when the name was `cleanup` is
`/cleanup` for them. So let the queue run empty before such a change, or give what is left to one of the apps
afterwards, in the database: `UPDATE fyrqo_jobs SET name = 'billing/cleanup' WHERE name = 'cleanup'`.

## Public assets

Use `publicAssets` when apps share a public directory. Route filters select pages and
endpoints independently of these files.

```ts title="fyrqo.config.ts"
export default defineConfig({
  publicAssets: { exclude: ['**/*.psd'] },
  services: {
    web: { publicAssets: { include: ['shared/**', 'previews/**', 'favicon.ico'] } },
    admin: { publicAssets: { include: ['shared/**', 'dashboard/**'] } },
    api: { publicAssets: { include: [] } },
  },
})
```

Use Bun globs relative to `publicDir` with forward slashes. A leading slash is optional.
A pattern that ends in a name means that file, or everything in the folder of that name:
`internal`, `internal/` and `internal/**` leave out the same files. `*.svg` and `shared/*` select
files at that level alone. The build warns about an `include` pattern that matches no file, and
about a name in `exclude` that is not there.
Omitting `include` selects every file. An empty list selects none. An exclusion wins over
a matching inclusion. A service replaces each list it supplies and inherits the others.
Use `inherit: { publicAssets: false }` to start that service without the root filters.

The same selection applies to dev file requests, `images.public` discovery and the production
copy. Use regular files for filtered assets. An included symlink fails a filtered build.
Imports, plugin output and generated files have their own build steps. Keep secrets outside
the public directory.

Run `fyrqo build web --report files` and inspect `publicAssets` in
`.fyrqo/services/web/loading.json` for the sorted paths, byte sizes and inclusion decisions.
This local report includes the names of excluded files. Keep it out of the deployment.

## One app in several forms

`forms` builds one app as a site, a desktop and phone app, and an extension. Each form has the options of the app with its own over them, and its [adapter](/docs/extension#one-app-every-form) decides how the pages are made.

```ts title="fyrqo.config.ts"
import { defineConfig } from 'fyrqo/config'
import { extension } from 'fyrqo/extension'
import { tauri } from 'fyrqo/tauri'

export default defineConfig({
  services: {
    store: {
      srcDir: 'src/store',
      forms: {
        web: {},
        desktop: { adapter: tauri() },
        extension: {
          adapter: extension({ pages: { popup: '/popup' } }),
          routes: { include: ['/popup'] },
        },
      },
    },
  },
})
```

A form is a named app: `store-web`, `store-desktop` and `store-extension`, each with its own folder in `dist`. Every command takes one of them, or `store` for all.

```sh
fyrqo build store            # all three
fyrqo dev store-extension    # one of them
```

In a project with one app, write `forms` at the root of the config. They are then called `web`, `desktop` and `extension`.

A form takes every option of a named app but `srcDir` and `entry`, since all of them share one source. Its `plugins` come after the app's, and its `excludePlugins` adds to the app's. The forms share the [translations](/docs/i18n) too.

A component learns its form from `import.meta.env.FORM`:

```tsx
export function Download() {
  if (import.meta.env.FORM !== 'web') return null
  return <a href="/download">Get the desktop app</a>
}
```

The build puts the name in, so code for another form is not in the bundle. `fyrqo sync` types it: a name that is no form of the app is a type error. In an app without `forms` it is `undefined`.

## Selecting apps

```sh
fyrqo dev                       # defaultService if configured
fyrqo dev --all                 # gateway for all apps
fyrqo build web admin           # selected outputs in series
fyrqo build --all --parallel=2  # at most two active builds
fyrqo preview --service admin   # one built app
fyrqo preview web api --parallel
```

`dev`, `build` and `preview` accept names or repeated `--service name`. With no selection,
they use `defaultService`. Without a default, an interactive terminal offers the names,
numbers and an all-apps choice. Enter selects the first app. CI and redirected input or
output select all apps without prompting. A single app needs no selection.
Use `--all` to override a default explicitly. Startup and builds run one at a time unless
you request `--parallel` (two at a time) or `--parallel=N` (a positive integer).
With no names, `--parallel` selects all apps. Once started, servers run together.
Use serial builds on a memory-constrained machine. Each app still has its own output
in `dist/<name>` and scratch files in `.fyrqo/services/<name>`.

## Separate source trees

Supply `entry` when a service has its own source directory. The following alternative
keeps billing and search next to their own routes.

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
import { apiDocs, logs, openapi } from 'fyrqo/plugins'
import { defineService } from 'fyrqo/server'

export default defineService({
  routes: './routes', // the default
  hooks: './hooks.ts', // the default
  plugins: [logs(), openapi(), apiDocs()],
})
```

Without `services`, nothing changes: the app builds into `dist/`, `fyrqo dev` serves it, and no code of this page is in it. [examples/services](https://github.com/fyrqo/fyrqo/tree/main/examples/services) has three services, one built for Rust.

## A service's options

An optional start file exports `defineService()`. This function takes any option of `fyrqo.config.ts` a single app has (`app`, `api`, `server`, `security`, `plugins`, `backend`…), plus its folders:

- **`routes`**, **`hooks`**, **`channels`**, **`jobs`**: from the start file's folder, `./routes`, `./hooks.ts`, `./channels` and `./jobs` by default. `routes` is a folder or `{ dir, ...routes }`, `jobs` is `{ dir, ...jobs }`. `backend.crate` is from there too.
- **Deployment** settings in the config entry take precedence. Set `entry` (the start file), `port`, `host`, `tls`, `runtime`, `routes` (its [include and exclude lists](/docs/api-mode)), `env` (the variables it needs, as [`env`](/docs/server-and-browser-code#env-files)), `hosts` and `isolation` there. The root config owns `services`, `outDir` and `workDir`.
- **Adapters** can differ between services. To build a static site alongside a server, set the static adapter in the site's start file. Other services inherit the root adapter.

```ts title="src/server.ts"
import { staticAdapter } from 'fyrqo/adapters/static'
import { defineService } from 'fyrqo/server'

export default defineService({ adapter: staticAdapter() })
```

## Inheritance and overrides

The project supplies defaults. The optional start file overrides those defaults. The named block
overrides both. Deployment variables and CLI flags have the last word on settings they support.
Use `fyrqo config show web` to see the options of an app, each with where it was set, and `fyrqo config diff web api`
to see what two apps have that is not the same, their plugins too. A value that may be private shows as `[redacted]`,
or as `differs` when the other app has another one.

```ts title="fyrqo.config.ts"
import { defineConfig } from 'fyrqo/config'
import { compression, health } from 'fyrqo/plugins'

export default defineConfig({
  server: { limits: { bodyBytes: 1048576, requestTimeout: 10000 } },
  plugins: [compression(), health()],
  resources: { usage: '90%' },
  services: {
    web: {},
    api: {
      server: { limits: { requestTimeout: 30000 } },
      resources: { workers: 2 },
      excludePlugins: ['compression'],
    },
    jobs: { inherit: { plugins: false }, deploy: false },
    standalone: { inherit: false },
  },
})
```

Here `api` still has the 1 MiB body limit and the 90% utilization target. Plain nested options inherit
sibling fields. Lists replace the previous list, including `[]`. Adapters and driver implementations
are complete values. Explicit `false` and zero count where their option supports them.
Older versions replaced objects below the first level. Use `inherit: { server: false }`
to discard the whole root server group before applying local values.

Plugins normally run in project, start-file and named order. A later plugin with the same name
replaces the earlier instance and runs in the later layer. Duplicates within a layer fail.
Use `excludePlugins` to remove individual inherited plugins. The `rules` the app inherits go without the
keys of plugins it leaves out. When an app replaces or excludes some
plugins of a list, write each plugin of that list as an element of its own, in the config or in a
constant. The build leaves the others out of the app's server, and stops at a list it can't split
(see [The list on the server](/docs/plugins#the-list-on-the-server)). Use `inherit: { plugins: false }`
to skip the entire project list. A local empty plugin list adds nothing.
`inherit: false` keeps workspace paths, registry, source isolation and selection. It removes all
inherited application settings, including application security plugins. Review the result before deploying.

Named services declare every browser variable in `env.public`. The configured public prefix is
also required. A single app without `services` keeps prefix-based discovery. Declare private names
in `env.server`. The CLI checks `FYRQO_SERVICE_web__DATABASE_URL` before `DATABASE_URL` for the
declared key in `web`. Use the exact service name. Bindings are scoped to the app. JavaScript that
reads the operating system environment directly can still see process-wide variables. Isolate
untrusted code in separate processes with separate credentials. A standalone adapter or native
binary should receive its own environment from its host.

See [resource controls and blue-green releases](/docs/blue-green) for per-app deployment options.

Set `backend.crate` in a service entry file when only that service uses a native crate.
`fyrqo sync` collects the service's Rust module declarations and public environment types for
the whole project. A crate in the root config is inherited by other services as well.

## Check and generate

`fyrqo check --json` inspects all service source directories. Use
`fyrqo generate page /reports --service web --dry-run` to preview the destination before writing
a route. The service's route lists still decide whether the build serves it.

## `fyrqo dev`

`fyrqo dev --all` builds and serves every service, each with its own rebuilds, live updates and error overlay. By default services start in declaration order. Put the service you want to use first at the top of the list. It can serve requests while a later service compiles native code. Each service reserves its own host and prefix or port during startup and answers 503 until it starts. A build error opens the error overlay. A service that cannot start responds with 503 while the others keep serving. Each log line starts with the service's name.

By default they share the dev port, one prefix each:

```text
  fyrqo dev: 3 services

    web at http://localhost:3977/web (and /)
    billing at http://localhost:3977/billing, and for billing.localhost
    search at http://localhost:3977/search
```

- **By prefix**: `/billing/invoices/1` is billing's `/invoices/1`. The prefix is gone from the request it sees; `X-Forwarded-Prefix: /billing` says it was there. Stripping the prefix preserves the host, query parameters and any repeated slashes in the remaining path.
- **By `Host`**: a service with `hosts: ['billing.localhost']` answers every path of a request for that host (`*.localhost` resolves to your machine), with no prefix.
- **A service whose own route list has the prefix**, such as `admin` with `routes: { include: ['/admin'] }`, gets the path unchanged. Its addresses are those of production.
- **The first service** answers what no prefix or host claims, so its pages work at `/`. The pages of any other service have their scripts, styles and live updates under a prefix too, but their links are absolute paths without it: open such a service by host or on its own port.

`dev: { servicePorts: true }` gives each its own port instead: its `port`, or the dev port for the first one and the next ports for the others.

## `fyrqo build` and `fyrqo start`

`fyrqo build --all` writes each service into `dist/<name>/`, a build of its own: its server, client files, its adapter's output and a `service.json` naming its runtime. `fyrqo build billing search` builds those. A build is the one-app build: budgets, checks, the Rust compile with `runtime: 'rust'`, the adapter.

An app that gets `services` builds into another folder than before: what was `dist/index.js` is `dist/main/index.js`. Change the command that starts it, or use `fyrqo start main`. Once each service has a build, the files of the earlier one are removed from `dist`, so that nothing starts the old version by mistake.

`fyrqo start billing` runs a built service, on the runtime it was built for, with the port, host and TLS of its config entry. `fyrqo start` runs every built service, a process each, so one that stops leaves the others running. `fyrqo routes billing` lists one service's routes.

Services started together never share an address:

- A service with a `port` (or `server.listen`) keeps it, also when `PORT` is set.
- The others get ports in a row, in the order of `services`: 3000, 3001, 3002 and so on. `--port`, `PORT` or
  `server.port` at the top of the config sets the first one. A port that another service has is left out.
- Two services with the same address stop the start, with both names. `fyrqo build` and `fyrqo doctor` warn about
  them before. A `server.admin` at the top of the config is the same address for all of them: give each service its
  own `server.admin.port`.

The start prints where each one listens:

```text
fyrqo start web at http://localhost:3000/
fyrqo start admin at http://localhost:3001/
```

Alone, a service without a `port` listens on `PORT`, or 3000. So services that each have a container or a machine
of their own need no ports in the config.

`fyrqo preview --all` serves all builds locally, including static ones. `fyrqo preview billing` runs just that service.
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

A second service in the same process needs an address of its own too: `start()` refuses one that is in use.

## Deploying

A deployment takes `dist/billing/` alone: `NODE_ENV=production bun dist/billing/index.js`, `dist/billing/server/app` for Rust (with `FYRQO_DIST` set to the folder), or the platform's output its adapter wrote. Two services behind one address are routed by your load balancer, by host or path.

On a hosting platform every service is a deployment of its own, with its own output folder and a name that starts with the app's: `<app>-<service>`. The build prints the command for each one. For the service `web` of an app named `shop`, from the project's root:

| Host | It is | Output in `dist/web/` | Command |
| --- | --- | --- | --- |
| Cloudflare | the Worker `shop-web` | `cloudflare/` | `wrangler deploy -c dist/web/cloudflare/wrangler.json` |
| Vercel | the project `shop-web` | `.vercel/output/` | `vercel deploy --prebuilt --cwd dist/web --project shop-web` |
| Netlify | the site `shop-web` | `client/`, `netlify/functions/` | `netlify deploy --no-build --dir dist/web/client --functions dist/web/netlify/functions --site shop-web` |
| AWS Lambda | a function you name | `lambda/` | zip the folder |

Vercel and Netlify want the project or site to exist: create it once. If yours has another name, put that name in the command. More on Workers, and how a service gets its own name and domain there, is on [Cloudflare](/docs/cloudflare#several-services).

When two services would still take the same name, domain, queue or folder of a host, the build stops and names both.

### Two static apps under one address

A static host serves one folder. An app of its own at `/admin` says whose address it shares:

```ts title="fyrqo.config.ts"
import { defineConfig } from 'fyrqo/config'
import { staticAdapter } from 'fyrqo/adapters/static'

export default defineConfig({
  adapter: staticAdapter(),
  services: {
    web: { routes: { exclude: ['/admin'] } },
    admin: { into: 'web', routes: { include: ['/admin'] } },
  },
})
```

`fyrqo build` puts the finished `admin` into `dist/web/static/`, which is the folder to deploy:

- Its pages, scripts and other files go beside those of `web`. When both have a file of the same name with other content, the build stops and names it.
- Its header rules count for `/admin` alone, and those of `web` no longer do there. Each app keeps its own `security`. The rules in `public/_headers` and `public/_redirects` come along.
- Its 404 page becomes `/admin/404.html`. Cloudflare Pages takes the 404 page of the nearest folder, and so does `fyrqo preview web`. Netlify and GitHub Pages know only the one at the root.
- Its sitemap goes into the one of `web`. The `robots.txt` is that of `web`.

`fyrqo build admin` alone renews its part of `dist/web`, and `fyrqo build web` alone takes the last build of `admin`. All pages of `admin` need a folder of their own, here `/admin`. A link from one app to the other loads the page anew, as they share no client router.

A worker script gets the policy of the address it is at. If `admin` starts one, set its `assetsPrefix` to `/admin/_fyrqo/`.

**Builds on the host's machines** (a Git repository connected to Vercel, Netlify or Cloudflare): one project there is for one service. Set its build command to `fyrqo build web`. The output then goes where the host looks for it, so its own deploy step needs no options.

## Calls between services

### Two apps with the same paths

When services own different pages at the same URL, each application has its own TypeScript project. Keep `PageProps<'/'>` and `LayoutProps<'/'>` in the application. With a root `tsconfig.json`, run the following for each service after sync.

```sh
bunx fyrqo sync
bunx tsc -p .fyrqo/services/web/tsconfig.json
bunx tsc -p .fyrqo/services/admin/tsconfig.json
```

The projects extend the root compiler options, refer to the [declarations of the other apps](#each-app-with-options-of-its-own) and include local route, layout, job, channel and hook declarations. The combined declarations omit ambiguous keys. A single root type check can therefore report an unknown route for an overlapping path. Previously the first service silently supplied its types to the others. The service-specific HTTP client map remains available across projects.

`fyrqo build web` resolves only the named entries. Run `fyrqo sync` for the full client registry, or `fyrqo build` to check and build everything. A partial build preserves the existing registry. Keep shared contracts in modules that can be imported without starting another service. The runtime and adapter are validated after the target's settings are merged. Use `fyrqo info --json` for service names, output directories, adapters, runtimes and detected Rust crate versions.

`fyrqo dev web` starts that app alone at the root of its port. `fyrqo preview web` serves its build. Use `fyrqo jobs list` to see the built queues and `fyrqo jobs list --service worker` to inspect one. Select the queue explicitly for commands such as `fyrqo jobs retry 123 --service worker` when several services exist.

A full `fyrqo sync`, `fyrqo dev` or `fyrqo build` writes `.fyrqo/types/services.d.ts`: one type per service, of the endpoints it serves. `createClient` is then typed from the same schemas the service validates with:

```ts title="src/routes/api/invoice/[id]/+server.ts"
import { createClient, type Services } from 'fyrqo/client'
import { json, type RequestContext } from 'fyrqo/server'
import type { Invoice } from '../../../../../services/billing/invoice.ts'

const billing = createClient<Services['billing']>({
  baseUrl: process.env.BILLING_URL ?? 'http://localhost:3101',
})

export async function GET(ctx: RequestContext<'/api/invoice/[id]'>) {
  const invoice: Invoice = await billing.get('/invoices/[id]', { params: { id: ctx.params.id } })
  return json(invoice)
}
```

A route a service's lists leave out isn't in its type. The calls are HTTP: each service runs where it's deployed, at the URL you give it. The call says nothing about the visitor, so check in this endpoint who may read the invoice, in a [`guard`](/docs/sessions#guards) or in the handler. For a service in another repository, see [Other services' APIs](/docs/openapi#other-services-apis).

A client asks without a slash at the end. When the project has `app: { trailingSlash: 'always' }` for its pages, give the
API `app: { trailingSlash: 'ignore' }`. Otherwise each call goes through a 308, which a browser does not follow for the
preflight of another origin.

### Each app with options of its own

A caller sees the types of another app, not its code. `fyrqo sync` has your TypeScript write the declarations of each
app's endpoints, with the options and the global types of that app (`Env` on Cloudflare). The projects in
`.fyrqo/services/<name>/tsconfig.json` refer to them. So `web` can be stricter than `api`, and needs none of its types:

```sh
bunx fyrqo sync
bunx tsc -p .fyrqo/services/web/tsconfig.json
```

An editor reads the source behind the declarations. A change of a schema in `api` shows in `web` as you type, with no
command in between. `fyrqo dev` and `fyrqo build` write the declarations again, for a `tsc` beside them.

An app with a `tsconfig.json` of its own names the apps it calls in `references`, which `extends` does not hand on:

```json title="services/web/tsconfig.json"
{
  "extends": "../../tsconfig.json",
  "compilerOptions": { "noUncheckedIndexedAccess": true },
  "include": [".", "../../.fyrqo/services/web/types", "../../.fyrqo/types/services.d.ts"],
  "references": [{ "path": "../../.fyrqo/services/api/tsconfig.client.json" }]
}
```

- **After a pull or in CI**, run `fyrqo sync` before `tsc -p`. `tsc -b` does not work with these projects: it would build `api` without the files that only its own project names.
- **What only one app knows** has no meaning in another. When an endpoint answers with a global type of its app, `fyrqo sync` names the file, and callers read its source as before. Export the type from a module instead.
- **In an editor**, a type that a handler infers from its own `Env` is `any` for callers. `tsc` has the right one. A schema in [`responses`](/docs/openapi) is right in both.
- **Apps that share a routes folder** are one program, with one set of options. They refer to nothing.
- **TypeScript has to be installed** in the project. Without it, there are no declarations and no references.

### Types of another app's API

`ResponseOf`, `Body`, `Query`, `Params`, `ErrorOf`, `RequestOf`, `ApiResult` and `ApiErrorOf` name [a part of a call](/docs/openapi#typed-client).
For another app, write its API, the route, and the method when it is not the usual one (`POST` for `Body`, `GET` for the others):

```ts title="src/lib/invoices.ts"
import { type Body, isApiError, type ResponseOf, type Services } from 'fyrqo/client'

type Billing = Services['billing']

export type Invoice = ResponseOf<Billing, '/invoices/[id]'>
export type Created = ResponseOf<Billing, '/invoices', 'POST', 201> // the body of one status
export type NewInvoice = Body<Billing, '/invoices'>

export function whyNot(e: unknown): string | undefined {
  if (isApiError<Billing, '/invoices/[id]'>(e) && e.status === 404) return e.problem?.title
}
```

A route that the app does not have is a type error that lists those it has. So is a method that the route does not answer.

### The visitor's session

A page at `app.example.com` that calls `api.example.com` calls another origin. A browser sends no cookies there unless
the call says so, and shows the page no answer unless the API allows it. So both sides need a line.

The page passes `credentials` to `fetch`, with `init`:

```ts title="src/lib/api.ts"
import { createClient, type Services } from 'fyrqo/client'

export const api = createClient<Services['api']>({
  baseUrl: 'https://api.example.com',
  init: { credentials: 'include' },
})
```

The API names the origin of the page and allows credentials:

```ts title="fyrqo.config.ts"
import { defineConfig } from 'fyrqo/config'
import { cors } from 'fyrqo/plugins'

export default defineConfig({
  services: {
    web: { routes: { exclude: ['/api'] } },
    api: {
      routes: { include: ['/api'] },
      plugins: [cors({ origins: ['https://app.example.com'], credentials: true })],
    },
  },
})
```

- **Whose cookie.** The [session](/docs/sessions) is the API's: its answer to the sign-in sets the cookie, and the browser sends it to `api.example.com` alone. The server of `app.example.com` does not see it.
- **Same site.** The session cookie is `SameSite=Lax`, which subdomains of one domain satisfy. An API at another domain (`api.example.net`) does not get it.
- **Forms.** An origin in `cors()` may post forms and files too. It needs no entry in [`app.trustedOrigins`](/docs/security#cross-site-form-posts).
- **In the page only.** A loader of `app.example.com` never gets that cookie, so `init` does nothing for it. Make these calls in an island, or give the loader a token of its own.

**When the session has ended**, the API answers 401. `auth` can open a sign-in dialog and send the call again:

```ts title="src/lib/api.ts"
import { createClient, type Services } from 'fyrqo/client'
import { askToSignIn } from './sign-in.ts' // opens the dialog: true once signed in, false when it is closed

let dialog: Promise<boolean> | undefined

export const api = createClient<Services['api']>({
  baseUrl: 'https://api.example.com',
  timeout: 10_000,
  auth: {
    add: (request) => {
      request.init.credentials = 'include'
    },
    // Calls that are refused at the same time wait for the same dialog.
    challenge: () => {
      dialog ??= askToSignIn().finally(() => {
        dialog = undefined
      })
      return dialog
    },
  },
})
```

- **`add`** runs before each try. It can do what `init` does, so you need only one of them.
- **`challenge`** runs once per call, on its first 401, and may take as long as it likes. After `true`, the same call goes again, with the whole `timeout`. After `false`, it fails with the 401.
- **A `POST` goes again too.** That is right when the API refuses in a `guard` or a `before` hook, before anything is written. If a handler can answer 401 after a change, return `false` for it.
- **The dialog** needs a client without this `auth` for its own call. A wrong password is a 401 too, and would open the dialog again.

[`isNetworkError()`](/docs/openapi#typed-errors) tells a page without a connection from one that the API refused.

`init` takes the other options of `fetch` too, such as `cache`. The method, the headers, the body and the signal are the
client's own. [`credentials()`](/docs/openapi#credentials-in-the-typed-client) is something else: a token for each operation that asks for one.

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

Each service has its own document and reference page, as [one app's](/docs/openapi#the-reference-page): `/openapi.json` and `/docs/api` of that service. A service with `apiDocs()` also shows the other services' documents, at `/docs/api/<name>`, with the service switcher. They are the documents of each one's last build; `fyrqo build` builds a page again when another service's document changed during the same build.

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

<!-- api:start fyrqo/config: ServiceConfig, FormConfig, Isolation (generated by scripts/gen-api-docs.ts) -->

### `ServiceConfig`

A named app. Inherits the root options and can run directly from the shared source tree.

| Member | Type | What it is |
| --- | --- | --- |
| `inherit?` | `false \| Partial<Record<Exclude<keyof FyrqoConfig, 'services' \| 'forms' \| 'defaultService' \| 'srcDir' \| 'outDir' \| 'workDir' \| 'dev' \| 'types' \| 'isolation' \| 'port' \| 'portAttempts'>, false>>` | Use project options by default. Disable all inherited app settings or selected option groups. |
| `excludePlugins?` | `readonly string[]` | Omit inherited plugins by name, before writing generated types and bundles. |
| `entry?` | `string` | Optional start file, from the root. Its folder becomes the source directory. |
| `i18n?` | `Partial<I18nConfig> \| false` | Override inherited localization settings or disable localization for this target. |
| `port?` | `number` | The production server's port. Started alone, `--port` and `PORT` win. Without it: `server.port`, or 3000, and for apps started together the next free one from there. |
| `host?` | `string` | The production server's interface. `--host` and `HOST` win at deploy time. |
| `tls?` | `ServerOptions['tls']` | HTTPS, as `server.tls` takes it. |
| `runtime?` | `Runtime` | `ts` or `rust`. `--runtime` and `FYRQO_RUNTIME` win. |
| `system?` | `System` | The system it runs on, as `backend.system`. `--system` wins. |
| `routes?` | `RouteLists` | Which of its routes the service serves, as `backend.routes`; `--include` / `--exclude` narrow it at deploy time. |
| `hosts?` | `string[]` | `fyrqo dev` on one port: requests whose `Host` is one of these go to this service, whatever their path. |
| `into?` | `string` | Another app of `services` whose address this one shares. Both are static, and this one has its pages in a folder of its own (`/admin`): `fyrqo build` puts its files, header rules and 404 page into the build of the other. |
| `isolation?` | `Isolation` | This service's isolation check, over the config's `isolation`. |
| `forms?` | `Record<string, FormConfig>` | The forms the app is built in, by name: a site, a desktop app, an extension. Each has the app's options with its own over them, and is built, started and deployed as `<app>-<form>`. |

### `FormConfig`

One form of an app: any option of a named app but the source, which all its forms share.

```ts
type FormConfig = Omit<ServiceConfig, 'forms' | 'entry' | 'srcDir' | 'into'>
```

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
| `start` | Launches the built service `name` (`dist/<name>/`, from `fyrqo build`) in this process: the TypeScript server with its `serveOptions`, or its server in Rust or Duoryn. |

#### `start`

Launches the built service `name` (`dist/<name>/`, from `fyrqo build`) in this process: the TypeScript server with
its `serveOptions`, or its server in Rust or Duoryn. Its port, host and TLS are the config's; `argv` and `PORT` / `HOST` win.
A second service needs an address of its own: `argv: ['--port', '4000']`, or a `port` in the config.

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
| `env?` | `Record<string, string>` | Server bindings for this instance only. |
| `dist?` | `string` | The build output holding each service's folder (`dist`), from the working directory. Default `dist`. |
| `argv?` | `readonly string[]` | Deploy-time flags (`--port`, `--host`, `--workers`, `--include`…): they win over the config. Default: none. |

<!-- api:end -->
