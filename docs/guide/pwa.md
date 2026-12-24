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
- **Pages** come from the network, so they are always current. The last copy of each page visited is kept, and it is
  shown when the network is not there.
- **Files a page shows** (its icon, images, fonts, the manifest) are fetched with the `precache` pages that name them,
  then come from the network with the last copy kept for offline, like pages. A file is told by a name with an extension:
  `/photo.png` is one, a picture from `/api/photo/3` is not. The app's own `fetch()` calls are left to the network.
- **Nothing else is stored, and only so much.** A download (an answer to a visit that is not `text/html`, or has
  `Content-Disposition: attachment`) is not. Of the pages visited, the last `maxEntries` (100) stay, with `maxBytes`
  (25 MB) together, and of the files they show as many again. The oldest go first. The `precache` pages and the scripts,
  stylesheets and fonts of the build do not count.
- **`precache`**: pages fetched at install, so they open offline before a first visit. Default: the start URL.
- **`fallback`**: a page shown offline for a page never visited. Make it a normal route, e.g.
  `src/routes/offline/+page.tsx`. It is shown at the address that was asked for, so a reload opens the page once the
  network is back.
- **A new version is stored completely before the one before it goes.** When a `precache` page or a build file it loads
  does not arrive (no network, a server that is just starting), the new worker does not install. The old one goes on with
  all it has, and the browser tries again at a later visit. On a full disk, the pages and files visited with the old one
  make room. A `precache` page that is not there (404), or not for everybody, is left out, and the browser's console says
  so. One that sends its visitors to a sign-in on another origin does not arrive: leave it out of `precache`, which has
  the start URL when you do not set it.
- **The cache never breaks the app.** A cache that cannot answer is treated as a miss, and the request goes to the
  network.
- **A copy answers only the request it was stored for.** The worker reads its own caches and no other on the origin, and follows the stored response's `Vary`: a URL that answers by `Accept` (a page and an endpoint at one address) or by a header of your own never shows one representation in place of another. A visit, the client router and the worker's own `precache` all ask for a page with `Accept: text/html`, and share one copy of it.
- **Each build has its own caches.** A new build's worker takes over once it has all it needs, and deletes the older
  caches: those whose name starts with `offline.cachePrefix` (`fyrqo-`). Two apps on one origin (`/shop` and `/docs`)
  share the origin's caches, so give each its own prefix, or each deletes the other's.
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

### Pages of a signed-in visitor

**They are not kept**, so that the next person on the device cannot open them after a sign-out. A page answered with
`Cache-Control: private` or `no-store`, or with a `Vary` that names `Cookie` or `Authorization`, is not stored. (The
`Cookie` that the server names for the [language](/docs/i18n) of a page does not count.) The server says `private` by
itself when the page [read the session or a cookie, set one, or is behind a guard](/docs/rendering#the-header-cache).
Now and then an answer renews the cookie of the session, and says `no-store` for that alone. Where the worker has a copy
of the page, or of others of this visitor, it asks for the page once more and goes by the second answer. (Not for a page
that began or ended a session: the link to it may work only once.) When your app changes the session at every request,
every answer is like that, and no page is kept. Two things are yours to say:

- A page without a guard that knows the visitor from `ctx.request.headers`, itself or by a hook, is personal:
  `export const cache = 'private, no-cache'`.
- A page that looks at the session or a cookie, or has a guard, but shows everybody the same is not:
  `export const cache = 'public, no-cache'`.

The `precache` pages and the `fallback` are stored as everybody gets them: when they turn out to be personal, the worker
asks for them once more without the visitor's cookies. When a page that was stored turns personal, or answers with a
redirect, 401, 403, 404 or 410, the copy from before is deleted as that answer arrives.

**`offline.keepPersonalPages: true`** keeps them all the same, for an app whose users need their own pages on the way.
**The risk: whoever has the device can read these pages without signing in**, for as long as they are kept. They are
deleted when the visitor signs out:

- with a form or a call of your app (`fetch`) that ends the session: `ctx.session.destroy()` or `regenerate()`;
- with any form that the browser sends by itself (without the [client router](/docs/navigation#client-mode)), since it
  does not tell the worker what the answer was;
- when one of these pages answers with a redirect, 401 or 403, or with a page that is not personal.

Sign out with a form, not with a link: the worker does not notice a visit to `/logout`, only what the pages answer after
it. An app that signs in without `sessions()` answers its sign-in and its sign-out with a redirect or with
`Clear-Site-Data: "cache"` (the sign-out also with `"cookies"`, `"storage"` or `"*"`). A page with `no-store` is never
kept. For the worker to see a sign-out, requests other than `GET` pass through it with this option. Uploads do not
(`multipart/form-data`, files), so that a page can show their progress. **A script of yours that signs out therefore
sends no `FormData`**, but nothing, JSON or a `URLSearchParams`: `fetch('/logout', { method: 'POST' })`.
