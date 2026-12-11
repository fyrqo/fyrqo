---
title: API reference
description: Every export of fyrqo, fyrqo/store, fyrqo/server and fyrqo/config.
section: Reference
order: 3
---

# API reference

## `fyrqo`

| Export | Signature |
| --- | --- |
| `signal` | `signal<T>(value: T): Signal<T>` |
| `computed` | `computed<T>(fn: () => T): ReadonlySignal<T>` |
| `effect` | `effect(fn: () => void): () => void` (use `onCleanup` inside for teardown) |
| `batch` | `batch<T>(fn: () => T): T` |
| `untrack` | `untrack<T>(fn: () => T): T` |
| `onCleanup` | `onCleanup(fn: () => void): void` |
| `onMount` | `onMount(fn: () => void \| (() => void)): void` |
| `createRoot` | `createRoot<T>(fn: (dispose: () => void) => T): T` |
| `createContext` / `provide` / `useContext` | Values passed down the tree |
| `ErrorBoundary` | `<ErrorBoundary fallback={(error, reset) => …}>` catches errors in its children |
| `Suspense` | `<Suspense fallback={…}>`: a region that streams in when the data inside it is ready ([Streaming](/docs/streaming)) |
| `Await` | `<Await value={promise} fallback={…} error={(e) => …}>{(value) => …}</Await>` renders a promise's value |
| `isSignal` | `isSignal(v: unknown): boolean` |
| `mapArray`, `mergeProps`, `getOwner`, `runWithOwner` | Lower-level building blocks |
| `For` | `<For each={T[]} fallback?>{(item, index: number) => …}</For>` |
| `Show` | `<Show when={T} fallback?>{(value) => …}</Show>` |
| `href` | `href(route, params?, { search?, hash? }): string`: a link to a route id, type-checked ([Typed routes](/docs/routing#typed-routes)) |
| types | `Signal` (class), `ReadonlySignal`, `Component`, `HeadData`, `Params`, `PageProps`, `LayoutProps`, `ParentProps`, `RequestContext`, `RouteId`, `PageId`, `EndpointId`, `LayoutId`, `RouteParams`, `SearchParams`, `JSX` |

## `fyrqo/store`

| Export | What it does |
| --- | --- |
| `defineStore(id, setup, options?)` | Defines a global store ([State management](/docs/state-management)) |
| `useStore(definition)` | The store instance for this page or request |
| `persisted(key, initial, options?)` | One persisted, synced value |
| `searchParam(name, initial?)` | A signal mirrored to `?name=` |
| `resource(fetcher, options?)` | `{ data, error, loading, refetch }` |
| `webStorage('local' \| 'session')`, `indexedDBStorage(dbName?)`, `memoryStorage()` | Storage drivers |
| types | `Store`, `StoreDefinition`, `StoreOptions`, `PersistOptions`, `StorageDriver`, `StorageKind`, `Resource` |

## `fyrqo/navigation`

Navigation state and hooks. See [Navigation](/docs/navigation).

| Export | What it does |
| --- | --- |
| `navigation` / `useNavigation()` | `{ state, to, progress, error }` signals |
| `navigate(href, { replace?, keepScroll? })` | Navigate from code |
| `href(route, params?, options?)` | A type-checked link to a route id (also from `fyrqo`) |
| `refresh()` | Re-fetch and morph the current page |
| `beforeNavigate(guard)` | Return `false` to cancel; may be async |
| `afterNavigate(fn)` | After the new page has rendered |
| `historyLayer(onBack)` | History entry for an overlay, so back closes it |

## `fyrqo/router`

Route matching and the route types, for tools and adapters. Apps import `href` and the props types from `fyrqo`.

| Export | What it does |
| --- | --- |
| `href(route, params?, options?)`, `searchString(search)` | A link to a route id; `?a=1&b=2` from an object |
| `buildPath(pattern, params)` | Fills a pattern: `/blog/[slug]` + `{ slug: 'a' }` → `/blog/a` |
| `createMatcher(routes)` | `(pathname) => Match \| null`, static segments before params before rest params |
| `compilePattern(pattern)`, `createPrefixMatcher(pattern)` | A pattern as a regex; a test for "inside this folder" |
| `fileFor(path, isPage?)` | The file a prerendered URL is written to: `/about` → `about.html` |
| types | `PageProps`, `LayoutProps`, `RequestContext`, `RouteDef`, `Match`, `HeadData`, … |

## `fyrqo/server`

| Export | What it does |
| --- | --- |
| `json(data, init?)` | JSON response; typed (`TypedResponse<T>`), so the API client knows what an endpoint returns |
| `redirect(location, status = 303)` | Redirect response |
| `error(status, message?)` | Create an `HttpError` to throw: renders the nearest `+error` page |
| `notFound(message?)` | A 404 `HttpError`: renders the nearest `+404` page |
| `defer(promise)` | A loader value the page doesn't wait for: show it with `<Await>` ([Streaming](/docs/streaming)) |
| `revalidatePath(path)` | Drop a cached `revalidate` page (and its query strings, in every locale) so the next visit renders it ([ISR](/docs/rendering#isr-incremental-regeneration)) |
| `memoryCache(max?)` | The default in-memory ISR store; `CacheStore` is the type for your own |
| `HttpError` | The error class |
| `createHandler(app)` | Build a `(Request, platform?) => Promise<Response>` handler (used by adapters) |
| `renderToString(fn)` | Render a component tree to HTML |

## `fyrqo/config`

| Export | What it does |
| --- | --- |
| `defineConfig(config)` | Types `fyrqo.config.ts` ([Configuration](/docs/config)) |
