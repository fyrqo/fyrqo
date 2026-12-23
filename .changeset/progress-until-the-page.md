---
"fyrqo": patch
---

The progress of a client navigation shows until the page is there, also when the router leaves the page to the browser: when its request failed or stalled, or when a new version of the app is out. Before, `data-nav` went away while the browser still waited for the page, as if the click had led nowhere.

Changes (Pages): when client navigation leaves a page to the browser, `navigation.state` stays `loading`, `<html>` keeps `data-nav`, and a `+loading` page stays in place until the browser has the page. When a file comes instead of a page, they end after 30 seconds, or with the next navigation.
