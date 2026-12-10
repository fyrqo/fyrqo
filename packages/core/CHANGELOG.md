# @fyrqo/core

## 0.5.0

No changes in this release.

## 0.4.0

No changes in this release.

## 0.3.1

No changes in this release.

## 0.3.0

No changes in this release.

## 0.2.0

No changes in this release.

## 0.1.7

No changes in this release.

## 0.1.6

No changes in this release.

## 0.1.5

No changes in this release.

## 0.1.4

No changes in this release.

## 0.1.3

### Patch Changes

- 8a1cb78: JSX attribute types: a custom element that a library registers in `HTMLElementTagNameMap` takes its own attributes (`<pm-button loading>` is no longer read as `<img loading>`); every optional attribute accepts `undefined` (left out), so `exactOptionalPropertyTypes` apps can pass optional values through; and `spellcheck`, `translate`, `inputmode`, `enterkeyhint`, `autocapitalize`, `autocorrect`, `accesskey`, `nonce`, `part`, `exportparts`, `is`, `command` and `commandfor` are typed, as are `hidden="until-found"` and the standard events the list lacked (drag and drop, clipboard, composition, `beforetoggle`, `close`, `cancel`, `command`, `beforematch` and more), with element attributes the list lacked (`switch`, `list`, `scope`, `headers`, `rows`, `cols`, `label`, `sandbox`, `allow`, `referrerpolicy` and more).

## 0.1.2

### Patch Changes

- f4442ff: TSX accepts any attribute on custom elements (`<pm-button variant="soft">`), and `fyrqo dev`, `fyrqo build` and `fyrqo sync` write `.fyrqo/types/assets.d.ts`, so `import './app.css'` type-checks with TypeScript 6.

## 0.1.1

No changes in this release.

## 0.1.0

### Minor Changes

- First public release: compiled signals with inferred islands, file routing with loaders, actions and endpoints, streaming SSR, prerender and ISR, client-only pages, optional client navigation, global stores with optional persistence, middleware, and adapters for Bun, Node, Deno, Cloudflare, Vercel, Netlify, AWS Lambda and static hosting.
