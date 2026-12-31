---
'fyrqo': patch
---

A function that only the browser calls, such as `onMount(mountMap)` with a `mountMap` that uses `document` in a file of its
own, no longer stops a build for Rust. The build still says so where a loader, an endpoint or a component calls it.
