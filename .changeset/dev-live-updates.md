---
'fyrqo': patch
---

`fyrqo dev` updates open pages in place instead of reloading them: a page, component or server change is morphed into the page (scroll, focus, typed input, unchanged islands and stores keep their state), a CSS-only change swaps the stylesheets, and only a config change reloads. Every file the build reads is watched, so a package linked from outside the project (`file:`, `link:`, a workspace) or CSS and modules imported from another folder update the page too.
