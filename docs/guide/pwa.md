---
title: PWA & icons
description: Every app icon from one image, and an installable app that opens offline, from two options in fyrqo.config.ts, on every host and both runtimes.
section: Deploy
order: 6
---

# PWA & icons

Two options in `fyrqo.config.ts`: `icon` makes every icon an app needs from one image, and `pwa` makes the app
installable and able to open offline.

For an offline worker at `/shop/sw.js`, `scope` and `startUrl` default to `/shop/`. Keep the
starting page inside that scope. If you explicitly choose a wider scope, configure the host
to send the corresponding `Service-Worker-Allowed` header on the worker script.

## Install

An SVG icon is drawn with resvg (WebAssembly), a dev dependency of your app, not of Fyrqo. Install it once (or run
`fyrqo add icons`, which runs the same command):

```bash
bun add -d @resvg/resvg-wasm
```

Without it, a build with an SVG `icon` stops with this command. A PNG icon and `pwa` need nothing installed.

`bun create fyrqo --with pwa` and `fyrqo add pwa` set `pwa` and use the starter's `public/favicon.svg` as the `icon`.
Replace it with your own.

## Usage

```ts
// fyrqo.config.ts
import { defineConfig } from 'fyrqo/config'

export default defineConfig({
  icon: 'src/icon.svg',
  pwa: { name: 'Notes', themeColor: '#0b0b0f', backgroundColor: '#0b0b0f' },
})
```

Both write static files at build time and add their tags to `<head>`, so they work the same for prerendered and
server-rendered pages, on every host and on both runtimes.

## `icon`

Give an **SVG** (best: it is drawn sharp at every size) or a square **PNG of at least 512×512**. The build writes:

| File | For |
| --- | --- |
| `/favicon.ico` (16, 32 and 48 px) | browser tabs, and tools that ask for `/favicon.ico` |
| `/icons/icon.svg` (SVG sources) | browser tabs, sharp at any size |
| `/icons/apple-touch-icon.png` (180 px, opaque) | iOS home screens |
| `/icons/icon-192.png`, `/icons/icon-512.png` | the web app manifest |
| `/icons/icon-192-maskable.png`, `/icons/icon-512-maskable.png` | Android home screens, which crop icons to their own shape |
| Tauri's icons | [desktop and mobile apps](/docs/apps#icons) |

`icon.prefix` moves the folder (`prefix: '/brand/icons/'`); `favicon.ico` stays at the root, where browsers look for it.

Every page gets the `<link rel="icon">` and `<link rel="apple-touch-icon">` tags. A tag your `app.head` already has
(your own favicon, say) is kept, and the generated one is left out. A file of yours in `public/` with the same path
replaces the generated one.

Icons that must be opaque (the Apple touch icon, maskable and iOS icons) get a background, and maskable icons get
space around them so Android's crop never cuts into the logo:

```ts
export default defineConfig({
  icon: {
    src: 'src/icon.svg',
    background: '#0b0b0f',  // hex; default white
    maskablePadding: 0.1,   // per side, as a share of the size (the safe zone is the middle 80%)
    appleTouchPadding: 0,
  },
})
```

The icons are made once per source image and settings (cached in `.fyrqo/cache/icons`), so `fyrqo dev` does not
redraw them on every change.

## `pwa`

`pwa: true` uses the defaults, with the `name` from `package.json`. Every member of the
[web app manifest](https://www.w3.org/TR/appmanifest/) can be set:

```ts
export default defineConfig({
  icon: 'src/icon.svg',
  pwa: {
    name: 'Notes',
    shortName: 'Notes',
    description: 'Notes that sync.',
    themeColor: '#0b0b0f',        // also <meta name="theme-color">
    backgroundColor: '#0b0b0f',   // the splash screen
    display: 'standalone',        // fullscreen, standalone, minimal-ui or browser
    startUrl: '/',
    scope: '/',
    manifest: {                   // any other member, as written in the manifest
      orientation: 'portrait',
      categories: ['productivity'],
      shortcuts: [{ name: 'New note', url: '/new' }],
    },
    offline: { fallback: '/offline', precache: ['/', '/about'] },
  },
})
```

The build writes `/manifest.webmanifest`, with the `icon` set in it (unless `manifest.icons` gives its own), and
adds `<link rel="manifest">` to every page.

Browsers offer to install an app only when its manifest has an icon (Chrome asks for at least 144 px), so set `icon`
too. A build with `pwa` and no icon says so. An app that only has to open offline needs none: set
`display: 'browser'`.

### Offline

With `offline` (on by default), the build also writes a service worker, `/sw.js`, and one small script that
registers it after the page has loaded, so it costs nothing on the way to the first paint.

- **Build files** (`/_fyrqo/*`, hashed, never changing) are served from the cache. At install the worker fetches the
  ones the `precache` pages load (what their HTML names, and what those import statically), not the whole build:
  an app with a thousand lazy chunks downloads only what its start page uses. Any other build file is cached the first
  time a page uses it.
- **Files from `public/` a page shows** (its icon, images, fonts, the manifest) are fetched with the `precache` pages
  that name them, then come from the network with the last copy kept for offline, like pages. The app's own `fetch()`
  calls are left to the network.
- **The cache never breaks the app.** A cache that cannot answer is treated as a miss and the request goes to the
  network, and a `precache` page that fails to load is skipped instead of stopping the worker from installing.
- **Pages** come from the network, so they are always current. The last copy of each page visited is kept, and it is
  shown when the network is not there.
- **`precache`**: pages fetched at install, so they open offline before a first visit. Default: the start URL.
- **Personal pages are never kept.** A page answered with `Cache-Control: no-store` or `private` (a signed-in dashboard, say) is not stored, at install or later, so it can't outlive a sign-out in the cache. Mark such pages with either (`export const cache = 'private, no-store'`). A page with `revalidate` [behind a guard](/docs/rendering#behind-a-guard-or-a-hook) says `private` by itself. When a URL that was stored starts to answer that way, the copies from before are deleted as that answer arrives.
- **A copy answers only the request it was stored for.** The worker reads its own cache and no other on the origin, and follows the stored response's `Vary`: a URL that answers by `Accept` (a page and an endpoint at one address) or by a header of your own never shows one representation in place of another. A visit, the client router and the worker's own `precache` all ask for a page with `Accept: text/html`, and count as the same request for it.
- **`fallback`**: a page shown offline for a page never visited. Make it a normal route, e.g.
  `src/routes/offline/+page.tsx`.
- **Each build has its own cache.** A new build's worker takes over at once and deletes the older caches: those
  whose name starts with `offline.cachePrefix` (`fyrqo-`). Two apps on one origin (`/shop` and `/docs`) share the
  origin's caches, so give each its own prefix, or each deletes the other's.
- Requests to other origins and requests other than `GET` (forms, API calls) are left to the network.
- **Not in dev**: the worker would serve old builds from its cache while you edit. `fyrqo dev` writes the manifest
  only. Try offline with `fyrqo preview`.

The registration script is inline, and with a [Content Security Policy](/docs/security) its hash is added to
`script-src` like Fyrqo's other inline scripts. With Trusted Types on, as in `preset: 'strict'`, the worker registers
through Fyrqo's own policy, `fyrqo`, which accepts the address of this worker and no other. Keep `fyrqo` in a
`trusted-types` list of your own.

`offline: false` makes the app installable without a worker. Turning offline off later does not remove a worker
browsers have already installed. Deploy one that unregisters itself first, for example in `public/sw.js`:

```js
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', () => self.registration.unregister())
```
