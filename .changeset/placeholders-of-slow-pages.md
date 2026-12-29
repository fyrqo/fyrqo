---
"fyrqo": minor
---

Changes (Pages): a `+loading` page takes the place of the page on screen after 500 ms, and no longer after the 120 ms of `navigation.showAfter`. On a usual connection it was there for a moment only, which looked like a flicker. The new option `navigation.loadingAfter` sets the time.
