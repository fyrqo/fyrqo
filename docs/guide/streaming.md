---
title: Streaming & Suspense
description: Send the page at once and stream slow data in when it arrives, with defer, Await, Suspense, async components and +loading.
section: Data & server
order: 5
---

# Streaming & Suspense

Some data is slow: a report, recommendations, a third-party API. You don't have to make the whole page wait for it. Fyrqo sends everything that's ready in the **first bytes**, shows a fallback where slow data goes, and **streams** each finished part into place over the same response.

Pages that don't wait for anything are unaffected: they're still sent whole, as plain HTML.

## Defer slow loader data

Return a value wrapped in `defer()` from a loader, and the page renders without waiting for it. Show it with `<Await>`:

```tsx title="src/routes/dashboard/+page.tsx"
import { Await, type PageProps, Suspense } from 'fyrqo'
import { defer } from 'fyrqo/server'
import { getShop, getStats } from '../../lib/stats.ts'

export async function loader() {
  return {
    shop: await getShop(), // awaited: part of the first bytes
    stats: defer(getStats()), // streamed when ready
  }
}

export default function Dashboard({ data }: PageProps<'/dashboard'>) {
  return (
    <>
      <h1>{data.shop.name}</h1>
      <Suspense fallback={<p class="sk">Loading stats…</p>}>
        <Await value={data.stats}>
          {(stats) => <ul>{stats.map((day) => <li>{day.date}: {day.visits}</li>)}</ul>}
        </Await>
      </Suspense>
    </>
  )
}
```

What the browser gets:

1. **Right away:** the layout, the heading and "Loading stats…". The browser paints it, and islands in it become interactive.
2. **When `getStats` resolves:** the list, which replaces the fallback in place.

Start slow work without `await` and pass the promise to `defer` at once, so several requests run at the same time:

```tsx
export async function loader() {
  const stats = defer(getStats()) // runs while the shop is read
  return { shop: await getShop(), stats }
}
```

`defer` listens to the promise from then on, so it may fail at any time, also before the page is rendered. A promise that
the loader returns without `defer` streams too, but Fyrqo listens to it only when the loader has returned, and only in
the first 1,000 values of its data. One that fails before that ends the server process.

## `<Suspense>` and `<Await>`

- `<Suspense fallback>` marks a region that can wait. Everything inside that's waiting shows the one fallback, and the region streams in once **all** of it is ready.
- `<Await value fallback>` with a `fallback` is its own region. Without one, it uses the nearest `<Suspense>`.
- Regions stream **in the order they finish**, not the order on the page. Regions can be nested: an outer region streams with the inner region's fallback, and the inner one follows.
- Without any `<Suspense>` (or `fallback`), the page waits for the data before sending anything, like a normal `await`.

## In the browser

Inside an [island](/docs/islands), `<Await>` waits in the browser, and there is no stream:

- **Each `<Await>` shows its own `fallback`.** A `<Suspense fallback>` around it is a server feature: in the browser it shows nothing while it waits, and neither does an `<Await>` without a `fallback`. Give every `<Await>` an island renders its own `fallback`.
- **Only the current value counts.** When `value` changes (another record, a refresh), the region shows the new value's fallback, then its result. An older promise that settles later is ignored, whether it resolves or rejects, so it never replaces the newer record or what was typed into it. The region renders again only when its value changes or that value's promise settles.

```tsx
<Await value={order.value} fallback={<p>Loading the order…</p>}>
  {(o) => <OrderForm order={o} />}
</Await>
```

## Async components

On the server, a component can be `async`. It fetches its own data and returns markup:

```tsx
async function Forecast(props: { city: string }) {
  const weather = await getWeather(props.city)
  return <p>{props.city}: {weather.temp}°C</p>
}
```

Put it inside a `<Suspense>` to stream it; otherwise the page waits for it. Each async component is called **once** per request, however the page renders.

What it returns may wait for more: another async component, a promise, an `<Await>` or a `<Suspense>` works there as anywhere else on the page, and contexts hold after an `await`. For that the TypeScript servers need a runtime with `AsyncLocalStorage`: Bun, Node 22+, Deno, and Cloudflare with `nodejs_compat`. Where it's missing, let the component `await` everything that it shows.

Islands inside an async component become interactive on the same runtimes. Elsewhere an island rendered after an `await` stays static HTML and Fyrqo logs a warning. Render the island outside the async component, or pass it data from an `<Await>`. Async components run on the server only. In islands, use `<Await>` or `resource()`.

## Pages that wait: `+loading.tsx`

A route with a [`+loading.tsx`](/docs/loading-states) streams automatically. If its page waits for data, the layouts and the loading page are sent first, and the page follows. A page with nothing to wait for is sent whole, and the loading page is never shown.

## Errors

If a promise rejects, or gives an `error()` or another answer, which counts the same here:

- `<Await error={(e) => …}>` shows that instead.
- Otherwise the error goes to the nearest [`<ErrorBoundary>`](/docs/error-handling), inside the region or around it. One around a `<Suspense>` shows its fallback in the region's place; what it holds beside the region stays.
- If nothing catches it, the region keeps its fallback and the error is logged on the server. The response status was already sent, so a region can't turn the page into a 500.

A value the page doesn't show can fail too: the loader threw `notFound()`, a layout redirected, or no `<Await>` uses it.
`handleError` then hears the error, with `where: 'stream'`. (The Rust runtime starts deferred work when the page shows
it, so there it never runs.)

Errors outside any region behave as usual: the `+error` page, with the right status.

## Timeouts

Data gets 10 seconds by default. Change it with `renderTimeout` (milliseconds) in your config's `app`:

```ts
// fyrqo.config.ts
export default defineConfig({ app: { renderTimeout: 5000 } })
```

Past the timeout, a region shows what the nearest `<ErrorBoundary>` shows, and keeps its fallback without one. Data outside any region fails the page with **504**.

## Where streaming happens

| Where | What you get |
| --- | --- |
| Bun, Node, Deno, Cloudflare, Vercel, Netlify | Streamed, and compressed chunk by chunk (by the CDN, or on Bun, Node and Deno with [`compression()`](/docs/caching#compression)). |
| AWS Lambda | Streamed with the handler `index.stream` ([AWS Lambda](/docs/deployment#aws-lambda)). With `index.handler`, the complete page in one response (same HTML). |
| Static sites and prerendered pages | Complete HTML: the build waits for every region. |
| Client navigation | The router reads the whole response, with the progress bar, then shows it. |

Streamed regions are put in place by a tiny inline script, under 0.25 KB compressed, added only to pages that stream. Without JavaScript, readers see the fallbacks, so don't defer content that matters to search engines. Prerendered and static pages are always complete.

If you run behind nginx or another proxy, Fyrqo sets `X-Accel-Buffering: no` so the proxy doesn't hold the stream back.
