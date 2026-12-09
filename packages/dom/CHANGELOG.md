# @fyrqo/dom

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
