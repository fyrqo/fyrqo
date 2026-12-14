---
'fyrqo': patch
---

Client navigation no longer runs an inline module script again when it brings back one it has already run. Chromium keeps every inline module it runs until the page closes, so the island loader, run again on each visit to a page with islands, grew the page by about 1 KB per navigation. Code that should run on every page listens to `fyrqo:navigate-end`.
