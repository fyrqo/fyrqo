---
'fyrqo': minor
'@fyrqo/config': minor
'@fyrqo/target-tauri': minor
---

App icons and PWA from the config (RFC 0002):

- `icon`: one SVG (or a PNG of at least 512×512) gives `favicon.ico`, an SVG favicon, the Apple touch icon, manifest icons (plain and maskable), and Tauri's desktop and mobile icons. Their tags are added to every page, unless `app.head` has its own. Cached between builds.
- `pwa`: a web app manifest from the config (any member can be passed through), and by default a service worker: build files cached for good, pages network-first with the last copy offline, an optional `fallback` page, a new cache per build. Registered by one inline script that the CSP hashes. No worker in dev.
- `fyrqo tauri init` and Tauri builds write the icons when `icon` is set, instead of a placeholder.
