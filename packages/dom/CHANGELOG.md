# @fyrqo/dom

## 0.6.1

### Patch Changes

- Updated dependencies [a8cd6da]
  - @fyrqo/config@0.6.1
  - @fyrqo/core@0.6.1

## 0.6.0

### Patch Changes

- Updated dependencies [5787166]
- Updated dependencies [288d6b7]
  - @fyrqo/config@0.6.0
  - @fyrqo/core@0.6.0

## 0.5.0

### Patch Changes

- Updated dependencies [2929509]
  - @fyrqo/config@0.5.0
  - @fyrqo/core@0.5.0

## 0.4.0

### Patch Changes

- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
  - @fyrqo/config@0.4.0
  - @fyrqo/core@0.4.0

## 0.3.1

### Patch Changes

- d287d7d: Islands hydrate: they adopt the HTML the server sent instead of rendering it again, so entrance animations
  (`@starting-style`, CSS animations) play once, images and custom elements inside are kept, and focus, scroll and
  selection survive. The server marks dynamic children inside islands with `<!--[-->…<!--]-->` (both runtimes); an
  island whose HTML doesn't match is rendered from scratch, with a warning in `fyrqo dev`. Islands also always
  hydrate within a bounded time: idle waits have a timer, and a `client:visible` island whose content has no box
  (`display: none`) no longer waits forever. RFC 0006.
- Updated dependencies [d287d7d]
  - @fyrqo/config@0.3.1
  - @fyrqo/core@0.3.1

## 0.3.0

### Patch Changes

- Updated dependencies [71c7e5d]
  - @fyrqo/config@0.3.0
  - @fyrqo/core@0.3.0

## 0.2.0

### Minor Changes

- 8a659ca: Response headers and security from the config, the same on every host and both runtimes (RFC 0001):
  
  - `headers`: rules by path (`{ '/*': { 'X-Robots-Tag': 'noindex' } }`, `null` removes) for pages, endpoints and files, and in `_headers` on static hosts.
  - `security`: `X-Content-Type-Options` and `Referrer-Policy` (on by default, as before), and, when asked for, `Strict-Transport-Security`, `X-Frame-Options`, `Cross-Origin-Opener-Policy`, `Permissions-Policy` and a Content Security Policy with the hashes of every inline script Fyrqo writes, computed at build time, so it works for prerendered, rendered, streamed and cached pages alike.
  - Streamed regions end with `<fyrqo-swap>` instead of an inline script each, so a page's inline scripts are the same on every request.
  - Removed: `noTransform` (it also stopped Cloudflare's compression). Write `{ '/*': { 'Cache-Control': '…, no-transform' } }` if you need the header.

### Patch Changes

- Updated dependencies [8a659ca]
  - @fyrqo/config@0.2.0
  - @fyrqo/core@0.2.0

## 0.1.7

### Patch Changes

- @fyrqo/config@0.1.7
  - @fyrqo/core@0.1.7

## 0.1.6

### Patch Changes

- @fyrqo/config@0.1.6
  - @fyrqo/core@0.1.6

## 0.1.5

### Patch Changes

- 754de3e: An overlay opened while another one closes (a menu item that opens a confirm dialog) stays open. The closing menu stepped back over its history entry, the step arrived after the dialog had pushed its own, and the router took it for the back button and closed the dialog.
- @fyrqo/config@0.1.5
  - @fyrqo/core@0.1.5

## 0.1.4

### Patch Changes

- c8d9233: `<fyrqo-outlet>` (client navigation) is a defined custom element: it matched `:not(:defined)` forever, so code waiting for every element of a page to be defined never finished, and a `:not(:defined) { visibility: hidden }` rule hid the page.
- @fyrqo/config@0.1.4
  - @fyrqo/core@0.1.4

## 0.1.3

### Patch Changes

- 8a1cb78: Boolean ARIA attributes are written as `"true"` and `"false"`, on the server and in the browser: `aria-pressed={false}` is a toggle that is off, where it used to drop the attribute (no toggle at all) and `true` gave an empty value.
- 8a1cb78: An object or array given to a custom element is set as its property (`<pm-chart data={rows}>`, `<pm-theme-settings controller={controller}>`), as in Svelte and React 19; strings, numbers and booleans stay attributes. Server rendering leaves such values out of the HTML instead of writing `[object Object]`.
- 8a1cb78: The client router listens for link clicks and form submits on `window`, after every handler on the page: a link or form an island handles itself (`preventDefault()`) is no longer navigated by the router first.
- Updated dependencies [8a1cb78]
  - @fyrqo/core@0.1.3
  - @fyrqo/config@0.1.3

## 0.1.2

### Patch Changes

- Updated dependencies [f4442ff]
  - @fyrqo/core@0.1.2
  - @fyrqo/config@0.1.2

## 0.1.1

### Patch Changes

- @fyrqo/config@0.1.1
  - @fyrqo/core@0.1.1

## 0.1.0

### Minor Changes

- First public release: compiled signals with inferred islands, file routing with loaders, actions and endpoints, streaming SSR, prerender and ISR, client-only pages, optional client navigation, global stores with optional persistence, middleware, and adapters for Bun, Node, Deno, Cloudflare, Vercel, Netlify, AWS Lambda and static hosting.

### Patch Changes

- Updated dependencies
  - @fyrqo/core@0.1.0
