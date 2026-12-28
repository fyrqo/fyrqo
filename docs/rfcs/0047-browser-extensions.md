# RFC 0047: Browser extensions for Chrome and Firefox

- Start date: 2026-12-28
- Author(s): axxra
- Status: accepted by the founder on 2026-12-28, see the [tracker](tracker.json)

## Summary

`extension()` from `fyrqo/extension` is an adapter, like `tauri()`. It makes a Manifest V3 extension for Chrome and for
Firefox out of an app or a named app: its pages, a background script and content scripts. The render mode follows from
the adapter, so one project can be a site, a desktop app and an extension with the same components.

## Motivation

A popup or an options page is a small app: components, state that is kept, a few pages. The static adapter already makes
such pages, but no browser loads its output as an extension. The founder asked for this target for both browsers.

## What a static build does in an extension

Tried on 28 December 2026 with a page, islands, a stored store and links, in Chrome 159 and Firefox 162:

| | Chrome | Firefox |
| --- | --- | --- |
| A folder `_fyrqo/` | the extension is not loaded: names with `_` in front are reserved | loaded |
| Inline scripts (the island loader) | blocked, by a hash too; no island starts | blocked |
| Inline speculation rules | blocked, with an error in the console | not used |
| A link to `/options` | file not found | file not found |
| `/options` through the `navigate` event of the Navigation API | works, but not for a middle click | no event on an extension's pages |
| `background` | `service_worker`, a module | `scripts`, a module |
| `adoptedStyleSheets` in a content script's shadow root | works, also under a page's `default-src 'none'` | works, the same |
| `customElements` in a content script | `null` | there |

## Detailed design

### 1. The adapter

`extension({ pages, background, content, permissions, hostPermissions, manifest, chrome, firefox, browsers, dir })`. The
[guide](../guide/extension.md) has the options. It runs with the TypeScript runtime only: nothing of the server is left
in an extension, so there is nothing to compile to another language.

`hostOf()` says `static` for it. The report, the notes and `fyrqo preview` then need no rule of their own.

An adapter can now say two things about its host, which the build and the dev server follow:

- `assetsPrefix`: the prefix where the config names none. Here it is `/fyrqo/`.
- `pageFiles`: pages are opened by the names of their files. The client router and the PWA are then left out, and the
  build says so. A named app inherits the options of the project, and these two are for a site.

### 2. Pages

The static adapter writes the pages. Each is then changed in three ways:

1. An executable inline script becomes a file, named by its content, in the same place with the same attributes.
   Classic scripts still block and modules still wait, so the order is kept. Data blocks stay.
2. Speculation rules and the import map with the hashes of the files are left out. Neither can be a file.
3. A script comes first that gives a link the name of its file just before the browser follows it: at `pointerdown`,
   `focusin`, `click` and `submit`. `navigate()` asks the same script. One rule covers links in the page, links made by
   an island, new tabs and code, where a changed HTML would cover the first alone.

What no extension can run (a script of another server, an `onclick` attribute, an import map with packages) is named
with its page.

### 3. Scripts

The adapter gets `ctx.browser.script()` and `ctx.browser.styles()`: they compile a file as the app's islands are
compiled, with the same checks (no module of the server, public variables only, no value of a server variable in what is
written). The background script is one module, and a content script one classic file, as no browser loads a module there.

`mount()` from `fyrqo/extension/client` draws a component into a page of another site, in a shadow root.

### 4. Manifests

One manifest is made from the options and `package.json`, and each browser's own members are added to it. `manifest`,
`chrome` and `firefox` of the options come last. The build stops where a browser would refuse the extension (no name, a
version that is not one to four numbers). It warns where a store would: a long description, no icons, and in Firefox a
missing `id` or `data_collection_permissions`. The last one is a legal statement of the developer. It is never filled in.

### 5. Output

`dist/<app>/extension/<browser>/` and `<browser>.zip`. The zip holds no times and has one order, so the same sources give
the same bytes.

## Cost

No dependency. Apps with other adapters ship the same bytes: the line in `navigate()` is behind a constant of the build.

## Alternatives

- **Files without an ending** (`/options` as a file named `options`): no link would have to change, but a page `/notes`
  and a page `/notes/1` need a file and a folder of one name.
- **The client router in an extension:** it asks a server for the next page. A document from the disk is there at once.
- **A wrapper for `chrome` and `browser`:** both have `chrome.*` with promises in Manifest V3.
- **Reloading the extension from `fyrqo dev`:** it needs a connection and a permission in the extension that must never be
  shipped. Not part of this RFC.

## Adoption

New, and nothing changes for other apps. The guide has a complete example, which the end-to-end test builds and drives
in both browsers.

## Unresolved questions

Safari needs an Xcode project around the same files. It is not part of this RFC.
