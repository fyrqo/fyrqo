---
'fyrqo': minor
---

Seven values that were fixed are config options now, each with the value it had as its default:

- `images.maxPixels`: the largest source image accepted (40 000 000 pixels).
- `og.dir`: the folder of the link preview images in the output (`og`).
- `icon.prefix`: the URL folder the app icons are served from (`/icons/`).
- `i18n.fuzzyMatch`: how alike an old and a new source text must be for `fyrqo i18n extract` to keep the translation as `fuzzy` (0.6).
- `pwa.offline.cachePrefix`: the name prefix of the service worker's caches (`fyrqo-`). Two apps on one origin need a prefix each, or each deletes the other's cache.
- `preferences.storageKey`: the `localStorage` key reader preferences are mirrored to (`fyrqo:prefs`).
- `preferences.guardTimeout`: the longest a prerendered page stays hidden while the head script swaps it for the reader's locale (300 ms).
