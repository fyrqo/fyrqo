---
title: Loading states
description: Show skeletons with +loading.tsx, style the navigation state with CSS, and handle async data inside islands.
section: Data & server
order: 4
---

# Loading states

Fyrqo pages arrive as complete HTML, so most pages have nothing to "load". Loading states matter in four places: slow data on the server ([streaming](/docs/streaming)), between pages (client navigation), inside islands that fetch data, and while saving forms.

## Between pages: `+loading.tsx`

With [client navigation](/docs/navigation), add `+loading.tsx` to a folder to show a placeholder while a page in that folder loads:

```tsx
// src/routes/docs/+loading.tsx
export default function DocsLoading() {
  return (
    <article aria-busy="true" aria-label="Loading page">
      <span class="sk sk-title" />
      <span class="sk sk-line" />
      <span class="sk sk-line" />
    </article>
  )
}
```

- It's **prerendered at build time** (it takes no props), and the router downloads all of them when the browser is idle, so it shows instantly.
- It replaces only the **page content**, and only when the user is already in that folder (from one docs page to another, say), so it always sits inside the layout it was designed for. Layouts stay on screen. Navigating in from elsewhere keeps the current page visible, with the progress indicator, until the new page arrives.
- In an app with [several languages](/docs/i18n) it shows at the addresses of all of them, with its text in the language of the page the reader is on. Translate that text like any other.
- It appears only if the navigation takes longer than `navigation.loadingAfter` (500 ms by default). Until then the page on screen stays, and faster navigations go straight to the new page: a placeholder that is there for a moment is a flicker. The progress indicator shows earlier, after `showAfter` (120 ms).
- It appears only once every [`beforeNavigate` guard](/docs/navigation#guards-and-hooks) has agreed. While a guard is asked (an editor's "Discard your changes?"), the page stays as it is and only the progress indicator shows, so a visitor who stays finds the draft untouched.
- The page content it covers is not taken out: it stays in place, only hidden (the outlet shows the placeholder through a slot of its shadow root; the placeholder sits in a `<div slot="fyrqo-loading">` with `display: contents`), so its islands, what was typed into them and their state are kept. If the navigation fails (an error your `fyrqo:navigate-error` handler keeps the visitor on the page for), that content is shown again exactly as it was. When the new page arrives, the content is morphed into it as if no placeholder had been there: an island both pages have lives on, and one the new page does not have is disposed once.
- On the server, the same file makes a page that waits for data [stream](/docs/streaming): the layouts and the loading page are sent first.

The nearest `+loading.tsx` at or above the destination's folder is used. Open the [Navigation lab](/showcase#nav-lab), turn on the slow network and click a docs link to see this site's skeleton.

## Navigation progress

For a global indicator (a top bar, a spinner, dimming the page), style `<html data-nav>` and `--fyrqo-nav-progress`, or read `useNavigation()` in an island. See [Navigation state](/docs/navigation#navigation-state).

## Inside islands

Async data in an island has its own state. `resource()` gives you `data`, `error` and `loading` signals, and can keep a cached copy so revisits render instantly:

```tsx
import { Show } from 'fyrqo'
import { resource } from 'fyrqo/store'

async function getForecast(): Promise<{ summary: string }> {
  const answer = await fetch('/api/weather')
  // `fetch` does not fail for a 500. Without this line its error text would count as the weather, and be kept.
  if (!answer.ok) throw new Error(`HTTP ${answer.status}`)
  return answer.json()
}

export function Weather() {
  const forecast = resource(getForecast, { cacheKey: 'weather' })
  return (
    <>
      <Show when={forecast.data.value} fallback={<p class="sk" />}>
        {(now) => <p>{now.summary}</p>}
      </Show>
      <Show when={forecast.error.value}>
        <p>The weather could not be loaded.</p>
      </Show>
    </>
  )
}
```

Ask for the data, not for `loading`: that is `true` during a refresh too, while the cached copy could be shown. The placeholder is in the page's HTML already: on the server, a resource without `initial` is `loading`.

Stores saved to IndexedDB load asynchronously too: `store.$hydrated` is a signal that turns `true` once saved data is back, and stays `false` in the server's HTML. See [Persistence & sync](/docs/persistence).

## Forms

While a form posts in client mode, `navigation.state` is `submitting` and `<html data-nav="submitting">` is set. Disable the button or dim the form with CSS:

```css
:root[data-nav="submitting"] form {
  opacity: 0.7;
  pointer-events: none;
}
```

## Errors

A failed page load shows the nearest [`+error.tsx`](/docs/error-handling), inside its layouts. A failed island keeps its server HTML. A network failure during client navigation falls back to a normal page load. A form that got no answer stays, and is marked with [`data-nav-error`](/docs/navigation#a-form-without-an-answer).
