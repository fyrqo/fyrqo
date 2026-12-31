---
title: Navigation
description: Two modes. Document navigation prerenders pages for 0 KB of JavaScript. Client navigation updates pages in place, with navigation state, loading UI, prefetching, enhanced forms and native back-button support.
section: Performance
order: 2
---

# Navigation

Fyrqo has two navigation modes. Pick one per app in `fyrqo.config.ts`.

| What changes | `document` (default) | `client` |
| --- | --- | --- |
| JavaScript | 0 KB | about 10 KB, loaded once |
| A link click | Loads the next document (prerendered on hover) | Fetches the next page and updates only what changed |
| Islands and global stores | Start fresh on each page (stores reload from storage) | **Stay live** across pages |
| Loading state you can style | No | `navigation.state`, `data-nav`, `+loading` pages |
| Form posts | Full page load | Sent in the background, `submitting` state |
| Back / forward | Native | Native history entries, scroll restored |

Both work without JavaScript: links and forms are real links and forms.

## Document mode

A supporting browser can use Speculation Rules to prerender a page when someone hovers over or touches a link. The browser decides when to start and may skip speculation on a constrained device. Cross-document View Transitions animate the change where supported.

**A press during the animation counts.** While a View Transition runs, browsers give a press to the page as a whole, not to the link or button that you see. On a page with an island or the client router, a press ends the animation and goes to what is under the pointer. A page without any script has no code for this: there, `viewTransitions: false` turns the animation off.

```ts
export default defineConfig({
  app: {
    prerender: 'moderate', // 'conservative' | 'moderate' | 'eager' | false
    viewTransitions: true,
  },
})
```

Skip prerendering for a link (a logout link, say) with `data-no-prerender`.

**After a change nothing older is shown.** When a `POST`, `PUT`, `PATCH` or `DELETE` worked (a status below 400), your server's answer has the header `Clear-Site-Data: "prefetchCache", "prerenderCache"`. The browser lets go of the pages it made ahead, and the next click loads the page as it is now. Cookies, storage and the HTTP cache stay, and a `Clear-Site-Data` of your own is kept. An app without Speculation Rules (`prerender: false`, or no pages) does not send it.

The browser hears of a change only from such an answer. For one it cannot see (an API on another domain, a cookie that a script writes), put `data-no-prerender` on the links to the pages that show it.

## Client mode

```ts
// fyrqo.config.ts
export default defineConfig({
  navigation: {
    mode: 'client',
    prefetch: 'hover', // 'hover' (also focus and touch) | 'viewport' | 'none'
    viewTransition: true,
    showAfter: 120, // ms before data-nav is set, so fast navigations never flash a loader
    loadingAfter: 500, // ms before a +loading page takes the place of the page on screen
  },
})
```

`navigation: 'client'` is the short form. A small router (about 10 KB, compressed) then handles same-origin links and forms:

1. **Prefetch** the page on hover, focus or touch, or when links scroll into view.
2. **Fetch** it, with `x-fyrqo-nav: 1` so your server can tell.
3. **Morph** it into the current page. Only nodes that differ are touched, so the header, sidebars and their scroll positions, open `<details>`, and **live islands with unchanged props** all stay exactly as they are. What the server rendered [inside such an island](/docs/islands#static-children) becomes that of the new page. Global stores keep their state, and take [what the server changed](#stores-and-data-of-the-next-page).
4. Update `<head>` (title, meta, styles), push a **real history entry**, restore or reset scroll, move focus to the new `<h1>` (or to the section a link names, and after Back to the link that was used), and announce the page title to screen readers.

If anything unexpected happens (a non-HTML response, a network failure, a new deploy with different client code, a page that cannot be put in whole), the router falls back to a normal page load, once. After a form that is the page the form led to, so nothing is sent twice. When a newer version of the app answers a form itself ("Saved", or a field that is wrong), that answer is shown, without the scripts of the new version, and the next click loads the page. It never leaves the user stuck. That holds for Back to a place in a page (`/docs#install`) too.

**Security policies stay the browser's.** A page's `Content-Security-Policy`, `Permissions-Policy` and other document policies apply when a document loads, not when the router morphs one in. So a page that a path rule in `headers` gives its own policies (say `/admin/*` with a stricter CSP) is always reached by a normal page load, in both directions; pages under the same rules navigate in place.

The router knows the rules in `headers` and `securityHeaders()`, because the build reads them. It cannot know a policy that is set anywhere else: by a loader or the hooks with `ctx.setHeader`, by a middleware or proxy in front of the app, or by the host's own configuration (a `_headers` file, `vercel.json`, a CDN rule). Where such a policy differs between two pages, mark the crossing yourself with `data-reload`, on the link, the form or any element around them:

```tsx
{/* /billing gets a stricter CSP from the host: always a full page load, so the browser applies it. */}
<a href="/billing" data-reload>Billing</a>

{/* Every link out of a section that has its own policy. */}
<nav data-reload>…</nav>
```

**Scripts obey the policy of the page they come with.** Under [the strict preset](/docs/security#the-strict-preset) every kind of page opens in place: with islands, with streamed content, with JSON-LD, with a script of your own. A script runs only when that page's policy allows it. A policy with `'strict-dynamic'` lets every script run that another script puts in, so a page under one opens in place when all of its scripts have the page's nonce, and by a normal page load otherwise. A page with a script of your own that has a nonce opens by a normal page load, too, when the page on screen has no nonce to give it, as a prerendered page has none.

**A page that has to be kept apart is the browser's.** A page with `Content-Security-Policy: sandbox`, such as [HTML that visitors wrote](/docs/storage#files-from-visitors), is never put into the page that is open. The router lets the browser load it.

Links in open shadow roots also use client navigation. Set `data-reload` on a host to opt out. A link with `data-reload` is not prefetched either. Leaving such a page needs the same mark on its links back, or the stricter policy stays in force for pages morphed in after it.

**Fields keep what was typed while the server sends the same form.** The morph keeps an `<input>`, `<textarea>` or `<select>` it finds again, and with it what the visitor typed or chose, for as long as the server sends the same thing for it: the same default (the `value`, `checked` or `selected` attribute, a textarea's text), name and type, in a form that goes to the same address with the same hidden fields. So [`refresh()`](#guards-and-hooks) and a form posted back to its own page keep a draft, and a search box in the header keeps its text from page to page. When any of it differs, the field shows what the server sent. A form without an `action` goes to the page it is on, so the form on `/records/2` never holds what was typed on `/records/1`, and a file chosen there is dropped. A `<select>` whose list of options changed shows the server's choice. A checkbox or radio shows the `checked` the server sent and keeps the `value` it sent, none included: one without a `value` still sends `on`.

A field's record is its form's, wherever the field is: one outside the form, tied to it with `form="order"` (before it or after it in the page), follows the form, and so does a hidden field tied that way, which counts as one of the form's own. A form-associated custom element (a component library's field, which keeps its value in the element and sends it through `ElementInternals`) is replaced by a fresh one when its form holds another record, so it starts from the default the server sent for that record, changed or not; on the same record it is left alone, with what was typed into it.

**Custom elements run their own DOM.** Once its definition has run, a custom element (a component library's `<pm-tabs>`) sets roles, states, slots and tab stops on itself and on what is inside it, which the server never sent. While the server sends the same markup for it as before, the router leaves it as it is, with all of that and the visitor's choices in it, as it leaves an island with the same inputs. Once the server sends other markup for it, its place decides:

- **In a layout** (an app shell, a side bar, a header) it stays, with its listeners and all that was typed or opened in it. The router writes into it only what the server changed since the page before: a text, the `aria-current` of a link, an attribute the element observes (`observedAttributes`), what is new or gone, and the page in it. What the element or a script of yours changed there stays. A modal dialog or a popover that it shows over the page from its shadow root closes when another page opens or a link is followed, [as every overlay does](#mobile-and-the-back-button), and when a form was taken and led back to the page. A form that is refused leaves it open, and so does `refresh()`. An overlay that is neither, such as a drawer of its own, is the element's to close: listen to `fyrqo:navigate-end`. The element hears of a change as it does when any script makes it, by `attributeChangedCallback`, `slotchange` or a `MutationObserver`. One that looks at its children only when it is connected, to give each a role for example, misses new ones: give it an `id` that changes with them, and it starts again.
- **In the page** it is replaced by a new one made from that markup, which starts again. When the page that is open is answered again (a form that was refused, `refresh()`), it stays, as one in a layout does: a field shows its error and keeps what was typed.

One in a layout starts again, too, when it cannot take the change: when the server changed an attribute of its own that it does not observe (often `class`), or changed something at a place where the element or a script added, moved or removed nodes, and when it is a field that has another name or value now. To start one again on purpose, give it an `id` that changes. Two layouts with the same element at the same place, say an app shell around the shop and one around the admin pages, share it: give each its own `id` if the state of one has no place in the other. To keep one whatever the server sends, put `data-persist` on it. A custom element that is not defined yet is still only the server's markup, and is morphed like any element.

**What other scripts put on the page stays.** An element that a script adds to `<head>` or `<body>` (a chat, a consent banner, the styles of a library) is no page's, so it stays when the page changes. So do the classes and attributes that scripts set on `<body>`. What your own code adds there for one page only, it has to take away as the page is left, for example with `onCleanup` in the island that added it. One that a script adds while the document is still loading (before `DOMContentLoaded`) counts as the page's: put `data-fyrqo-keep` on it to keep it. What an island appends is never that early. One deeper in the page goes with the page. With `data-fyrqo-keep` it stays for as long as the element around it does. What a page brought goes with that page, also when a script moved it into `<head>` or `<body>`. What an island or a custom element moved there out of itself stays for as long as it does.

What changes only its place in the page goes on there: a frame, a video, an animation. In a browser without [`moveBefore()`](https://developer.mozilla.org/en-US/docs/Web/API/Element/moveBefore) a frame starts again then. A shadow root that the server writes (`<template shadowrootmode>`) comes with its page as it does on a document load.

A form that sends different records to one address, with nothing in its markup to tell them apart, needs an `id` that names the record (`<form id={`note-${note.id}`}>`): elements with different ids are never taken for each other. To keep a field whatever the server sends, put `data-persist` on it.

**An open `<details>` stays open while the server sends the same.** `open` is where the server writes its default and where the visitor's click lands, so the router remembers what the server last sent. A `<details>` in a shared layout that the visitor opened stays open from page to page, and one they closed stays closed, for as long as the server sends the same `open` (or none) as before; once the server sends the other, it follows the server. A `<dialog open>` the server sends (a notice) is treated the same way: dismissed, it stays dismissed. A dialog or popover the visitor opened is an overlay of the page being left, and [navigation closes it](#mobile-and-the-back-button).

**A link to a file is the browser's.** Many files are known by their address (`/report.pdf`). Of any other the answer tells: it is not HTML, or it has `Content-Disposition: attachment`. The router stops at the headers then and lets the browser ask for the file, which shows how far a download is and can stop it. Your server gets two requests for such a link, and the first one ends at its headers. With `download` on the link there is only one. After an empty response (204) the page stays as it is.

After a POST, a cross-origin redirect is handed to the browser as a document navigation, preserving a single submission.

A navigation waits up to 30 seconds for headers or the next HTML chunk, including when it takes over a pending prefetch. Then the browser loads the page itself. Set `app.navigation.fetchTimeout` in milliseconds to change this deadline or use `0` to disable it.

A posted form has no deadline, as in a browser without the router: an upload and an action take the time they take. A `fetchTimeout` that you set counts for forms too, from when the form is sent. For a form with files (`multipart/form-data`) it starts with the answer, because a browser does not tell a page when it has sent them. A form that gets no answer [stays on the page](#a-form-without-an-answer). The router never sends it again by itself, and never asks for its address with a `GET` instead.

With split CSS, speculation fetches only the page HTML. Hovering or focusing a link does
not preload its stylesheets. Once a visitor navigates, the router reuses the prefetched
response, stages the missing stylesheets with their integrity and media attributes, and
keeps the current styles applied until the swap. Moving to a different page cancels the
staged links. The `cssTimeout` bound also applies when traversing browser history.

**Prefetched pages are short-lived and few.** A prefetched page is reused for `prefetchTtl` (30 s by default) and let go the moment that has passed, whether or not anything else is prefetched. Use `navigation.prefetchMaxEntries` (default 32) and `navigation.prefetchMaxBytes` (default 8,000,000) to bound pages in flight and retained HTML. Each UTF-16 code unit counts as two bytes. The oldest entries go first, including requests still in flight. Set either limit to zero to disable prefetch requests. A page sent with `Cache-Control: no-store` is never kept for later.

**After a change nothing older is shown.** Every prefetched page is dropped when a form is posted, and again when its answer is there, since signing in or saving something changes what pages show. After [signing in or out](/docs/sessions#signing-out) the browser loads the next page, so nothing in memory outlives the session. The same goes for a call of the [typed client](/docs/openapi#typed-client) other than `GET` that worked, a [`mutation()`](/docs/persistence#writes-mutation) that worked, `refresh()` and a switch of language. After a request of your own that changes something, call `dropPrefetched()`:

```ts
import { dropPrefetched } from 'fyrqo/navigation'

await fetch('/api/votes', { method: 'POST' })
dropPrefetched()
```

### Stores and data of the next page

A store that is in use goes on with its state. When the server sends another value for one of its fields than it did before, the field takes it: after a form whose action filled the cart, the header shows it. A field that the visitor changed in the browser keeps its value, until your code says that it is saved or given up ([`$commit()`, `$revert()`](/docs/state-management#defaults-baseline-and-unsaved-changes)). A store that is saved in the browser goes by [`persist.source`](/docs/persistence#whose-state-a-store-starts-from-persistsource), as at the start: what the device has stays, unless the state is the server's.

A page made for every visitor (`prerender`, `revalidate`) knows nothing of the one who reads it. It changes only the fields that its loader or its components gave a value: the cart in the header stays as full as it was.

What a page gives a [`resource`](/docs/persistence#one-request-for-every-reader-key) as `initial` is newer than what was asked for before that page came, so it takes the place of what is in memory.

### Opting out

| Opt out with | Behaviour |
| --- | --- |
| `<a data-reload>` | Always a full page load (also on any ancestor, and on forms) |
| `target`, `download`, modifier keys | Native behaviour |
| Links to files (`.pdf`, `.svg`, …) and other origins | Native behaviour. A file at an address without an extension: `download` |
| `data-no-prefetch` | Don't prefetch this link |
| `data-persist="id"` | Keep this element and its contents across pages, even if the next page's HTML differs |
| `data-fyrqo-keep` | Keep an element that a script added, for as long as the element around it stays |

## Navigation state

Every client navigation goes through `idle → loading → idle`, or `submitting` for form posts. When the router leaves a page to the browser (its request failed or stalled, or a new version of the app is out), the navigation stays `loading` until the browser has the page. Use it three ways.

**1. CSS only.** The router sets `<html data-nav="loading">` once a navigation takes longer than `showAfter`, and from then on the `--fyrqo-nav-progress` variable (0 to 1):

```css
/* A progress bar along the top of the page */
body::before {
  content: "";
  position: fixed;
  inset: 0 0 auto;
  block-size: 3px;
  background: var(--brand);
  transform: scaleX(var(--fyrqo-nav-progress, 0));
  transform-origin: left;
  opacity: 0;
  transition: transform 0.3s, opacity 0.4s 0.2s;
}
:root[data-nav] body::before {
  opacity: 1;
}
```

Any overlay, spinner or page dimming you can write in CSS works. This site's ember bar and bolt badge are [about 60 lines of CSS](https://github.com/fyrqo/site/blob/main/src/styles/nav.css).

**2. In an island.**

```tsx
import { useNavigation } from 'fyrqo/navigation'

export function NavSpinner() {
  const nav = useNavigation()
  return (
    <p hidden={nav.state.value === 'idle'}>
      Loading {nav.to.value?.pathname} ({Math.round(nav.progress.value * 100)}%)
    </p>
  )
}
```

| Option (`navigation.…`) | What it does |
| --- | --- |
| `state` | `'idle'`, `'loading'` or `'submitting'` |
| `to` | Destination `URL`, or `null` when idle |
| `progress` | 0 to 1: estimated while waiting, exact while the page downloads |
| `error` | The last navigation error |

**3. Events**, for analytics or third-party scripts: `fyrqo:navigate-start`, `fyrqo:navigate-end`, `fyrqo:navigate-cancel` and `fyrqo:navigate-error` on `document`. A navigation to which no page came (a file, a 204) ends with `fyrqo:navigate-cancel`.

A page's scripts run when navigation brings them in, as they would on a document load, with one exception: an inline `<script type="module">` with the same text as one navigation has already run is not run again. A module is evaluated once per document, as one loaded from a URL is, and the browser keeps every inline module it runs until the page closes, so running the same one on every visit would grow the page. Code that should run on every page listens to `fyrqo:navigate-end`.

## Guards and hooks

```tsx
import { signal } from 'fyrqo'
import { afterNavigate, beforeNavigate } from 'fyrqo/navigation'

export function Editor() {
  const dirty = signal(false)
  // Return false to stay. Guards may be async: the navigation waits in `loading` state.
  beforeNavigate(() => !dirty.value || confirm('Discard your changes?'))
  afterNavigate((nav) => navigator.sendBeacon('/api/views', nav.to.pathname))
  // …
}
```

Guards registered by an island are removed when the island leaves the page.

In `afterNavigate` and in `fyrqo:navigate-end`, `nav.to` is where the navigation ended: after a redirect that is the page the visitor is on, not the address the link asked for. (`beforeNavigate` and `fyrqo:navigate-start` come before the request, and have the address asked for.)

Nothing leaves the screen while a guard is asked. `data-nav` and `navigation.state` show progress, and a [`+loading` page](/docs/loading-states) takes the page's place only after every guard has agreed. A guard that answers `false`, however late, leaves the page, its islands and what was typed into them exactly as they were.

A guard can refuse Back and Forward as well. The browser has moved to the other history entry by the time the guard is asked, so the router walks back to the entry of the page on screen (`history.go()`), by as many entries as the visitor moved. No entry is added: history keeps its order, and the next Back or Forward goes where it would have gone.

| Function | What it does |
| --- | --- |
| `navigate(href, { replace?, keepScroll? })` | Navigate from code. In document mode it's a normal page load |
| `href(route, params?, { search?, hash? })` | A link to a route id, checked by TypeScript: `navigate(href('/blog/[slug]', { slug }))`. See [Links with href()](/docs/routing#links-with-href) |
| `refresh()` | Re-fetch the current page and morph it in, keeping scroll and island state. In document mode it loads the page again |
| `dropPrefetched()` | Let go of the pages fetched ahead, after a request of your own that changed something. In document mode [your server's answer](#document-mode) does that |
| `beforeNavigate(guard)` | Runs before each navigation; return `false` to cancel |
| `afterNavigate(fn)` | Runs after the new page has rendered |
| `historyLayer(onBack)` | Give an overlay its own history entry, so back closes it |

## Mobile and the back button

Every client navigation is a real history entry, so **Android's back button, the iOS edge swipe and browser back/forward** walk through the pages the user visited, with their scroll positions. Back never jumps out of the app.

Each entry keeps the position its page was left at, whichever way it was left: Back returns to where the visitor was reading, and Forward after it does too. The position is written to the entry as scrolling ends, so a page loaded again (a reload, or Back from another site) also opens where it was. When the page is not tall enough yet to reach that position (part of it is still to come: a stream, an island, the page's own script), the browser stops short; the entry keeps the position the visitor left, the router goes there as the page grows, and it gives up once the visitor scrolls. A page left for another site goes into the browser's back/forward cache, and comes back from it exactly as it was: the router writes nothing to history as the page is put away, which would make Chrome evict it.

The focus goes with the position: after Back or Forward it is on what had it when the page was left, so `Tab` goes on from the link that was used. A link is found by its address, also when its list has other entries by then. After a link to a section the focus is on that section. A heading or a section that takes no focus by itself has a `tabindex` for as long as it has the focus.

Open overlays count too. In client mode, every `popover` and `<dialog>` gets a history entry while it's open, so **back closes the menu or dialog first**, as users expect on phones. A link followed or a form sent from inside an open overlay (a link to a place on the same page too) closes it and leaves its entry before the choice gets its own: back from the page chosen is the page it was chosen on, with the overlay closed. An address that the page is given while an overlay is open, such as a filter chosen in a menu and kept with [`searchParam`](/docs/persistence), stays however the overlay closes. (Safari before 26.2 and Firefox before 147 do not tell the page what the address was before Back: if that closes the overlay there, the page has its earlier address again.) Opt out with `data-no-history`. For custom overlays (a drawer that isn't a popover, or a dialog in the shadow root of an element, whose `toggle` event does not leave it), call `historyLayer`:

```ts
const release = historyLayer(() => drawer.close()) // back button closes it
drawer.onclose = release // closed another way: drop the history entry
```

An overlay that closes in another way than by Back leaves no entry behind: the page steps back over it. The entry stays where that step would do more than that:

- The page was given another address since the overlay opened. Your `popstate` and `hashchange` listeners would hear the old one.
- The browser follows a link to another site, or fetches a file. A step back would stop it.
- There is a frame in the page (an embedded map, a video, a preview). It moves through the same history as the page, and would go back too, to where it was when the overlay opened.

The next overlay takes such an entry over. (After a reload, or once the visitor is back from another page, it adds its own.) One press of Back goes past all of them. Only on the first page of a visit, where there is nothing to go back to, does that press do nothing.

When the browser plays its own back-swipe animation (iOS Safari), the router skips its view transition so the page doesn't animate twice. Pages restored from the back/forward cache reset the navigation state.

In a Tauri app on Android, the hardware back button uses the same history once the app calls [`installTauri()`](/docs/apps#in-the-browser): overlays close first, and the app never exits by surprise.

## Forms

In client mode, forms are submitted in the background:

- `GET` forms navigate to the new URL.
- `POST` forms set `state` to `submitting`. A redirect (`303`) navigates to the target; otherwise the page re-renders with the action's result (`form` prop) in place, keeping scroll position and what the user typed.
- A form answered on its own page (an error next to a field, or a redirect back to the page) leaves the visitor where they were: the reading position stays, and so does the focus, on the field or the button they used. To take them somewhere, say so in the answer. The first element with `aria-invalid="true"` gets the focus and is scrolled into view, also one in the open shadow root of a component library's field; without one, an element with `autofocus` that the page did not have before does (a "Saved" message with `tabindex="-1"`, say). An `autofocus` that was already there, like the one on the form's first field, moves nothing.
- A `POST` answered with something that is not a page (JSON from an endpoint, a file) is shown from the answer the router already holds. The form's request is the only one: the router never asks for the URL again, which would be a `GET` where the form had posted. A response with `Content-Disposition: attachment` is downloaded under its file name, and the visitor stays on the page; a `204 No Content` leaves them there too. JSON, plain text, CSV, a PDF or a picture opens the way the browser shows that type, under a `blob:` address instead of the form's URL. Any other type (SVG and XML can carry a script, and would run as a page of your app without the headers the response came with) is downloaded. Put `data-reload` on a form that always answers with a document of its own, and the browser submits it itself.
- `multipart/form-data` (file uploads) works as is.
- A `GET` form and a URL-encoded `POST` send exactly what the browser would send without the router: a file field as the file's name, line breaks in names and values as CRLF, the clicked button's name and value, and `application/x-www-form-urlencoded` as the content type.
- `text/plain` forms (or a button with `formenctype="text/plain"`) are submitted by the browser itself, so the endpoint gets exactly the native encoding.
- Where a form goes and how is read from its attributes, as the browser reads them: the clicked button's `formaction`, `formmethod`, `formenctype` and `formtarget` first, then the form's own. A field named `action`, `method`, `target`, `enctype` or `id` is just a field. A relative `action` is resolved against the page's `<base href>`, an empty or missing one is the page itself, and a `method` other than `post` or `dialog` is `GET`.

Without JavaScript, the same forms post normally. See [Loaders, actions & endpoints](/docs/data-loading).

### A form without an answer

The connection is gone, also in the middle of the answer, a `fetchTimeout` you set has passed, or a proxy answers for your server (`502`, `503`, `504`). The form then stays on the page with everything that was typed, and has the attribute `data-nav-error` until it is sent again. Say so next to the button:

```tsx
export default function Checkout() {
  return (
    <form method="post">
      <input name="address" aria-label="Address" />
      <button type="submit">Place order</button>
      <p class="not-sent" role="alert">No answer yet. Please try again in a moment.</p>
    </form>
  )
}
```

```css
form:not([data-nav-error]) .not-sent {
  display: none;
}
```

Scripts find the reason in `navigation.error` and in the event `fyrqo:navigate-error`. For an answer it is an error with the status, such as `HTTP 502`.

A form that is sent again unchanged is the same request, with the same `Idempotency-Key`. So a page that exports [`idempotent`](/docs/sessions#idempotency-keys) places one order, however often the visitor presses the button, and shows them the answer to the first request. A form in which something changed is a new request, and so is one that was answered. Of a file, the name, the size and the time of its last change count. A `formdata` listener that adds another value each time, such as the time, makes each press a new request.

An answer that is no page and says when to come again (`Retry-After`, for example with a `429`) is treated the same way: the form stays.
