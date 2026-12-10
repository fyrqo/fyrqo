# @fyrqo/target-tauri

## 0.6.1

### Patch Changes

- Updated dependencies [a8cd6da]
  - @fyrqo/config@0.6.1
  - @fyrqo/adapter-static@0.6.1
  - @fyrqo/realtime@0.6.1

## 0.6.0

### Patch Changes

- Updated dependencies [5787166]
- Updated dependencies [288d6b7]
  - @fyrqo/config@0.6.0
  - @fyrqo/adapter-static@0.6.0
  - @fyrqo/realtime@0.6.0

## 0.5.0

### Patch Changes

- Updated dependencies [2929509]
  - @fyrqo/config@0.5.0
  - @fyrqo/realtime@0.5.0
  - @fyrqo/adapter-static@0.5.0

## 0.4.0

### Patch Changes

- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
  - @fyrqo/realtime@0.4.0
  - @fyrqo/config@0.4.0
  - @fyrqo/adapter-static@0.4.0

## 0.3.1

### Patch Changes

- Updated dependencies [d287d7d]
  - @fyrqo/config@0.3.1
  - @fyrqo/adapter-static@0.3.1
  - @fyrqo/realtime@0.3.1

## 0.3.0

### Minor Changes

- 71c7e5d: App icons and PWA from the config (RFC 0002):
  
  - `icon`: one SVG (or a PNG of at least 512×512) gives `favicon.ico`, an SVG favicon, the Apple touch icon, manifest icons (plain and maskable), and Tauri's desktop and mobile icons. Their tags are added to every page, unless `app.head` has its own. Cached between builds.
  - `pwa`: a web app manifest from the config (any member can be passed through), and by default a service worker: build files cached for good, pages network-first with the last copy offline, an optional `fallback` page, a new cache per build. Registered by one inline script that the CSP hashes. No worker in dev.
  - `fyrqo tauri init` and Tauri builds write the icons when `icon` is set, instead of a placeholder.

### Patch Changes

- Updated dependencies [71c7e5d]
  - @fyrqo/config@0.3.0
  - @fyrqo/adapter-static@0.3.0
  - @fyrqo/realtime@0.3.0

## 0.2.0

### Patch Changes

- Updated dependencies [8a659ca]
  - @fyrqo/config@0.2.0
  - @fyrqo/adapter-static@0.2.0
  - @fyrqo/realtime@0.2.0

## 0.1.7

### Patch Changes

- Updated dependencies [8da02de]
  - @fyrqo/adapter-static@0.1.7
  - @fyrqo/config@0.1.7
  - @fyrqo/realtime@0.1.7

## 0.1.6

### Patch Changes

- Updated dependencies [9cc5fb5]
  - @fyrqo/adapter-static@0.1.6
  - @fyrqo/config@0.1.6
  - @fyrqo/realtime@0.1.6

## 0.1.5

### Patch Changes

- @fyrqo/adapter-static@0.1.5
  - @fyrqo/config@0.1.5
  - @fyrqo/realtime@0.1.5

## 0.1.4

### Patch Changes

- @fyrqo/adapter-static@0.1.4
  - @fyrqo/config@0.1.4
  - @fyrqo/realtime@0.1.4

## 0.1.3

### Patch Changes

- Updated dependencies [8a1cb78]
  - @fyrqo/adapter-static@0.1.3
  - @fyrqo/realtime@0.1.3
  - @fyrqo/config@0.1.3

## 0.1.2

### Patch Changes

- @fyrqo/adapter-static@0.1.2
  - @fyrqo/realtime@0.1.2
  - @fyrqo/config@0.1.2

## 0.1.1

### Patch Changes

- Updated dependencies [87cca62]
  - @fyrqo/realtime@0.1.1
  - @fyrqo/adapter-static@0.1.1
  - @fyrqo/config@0.1.1
