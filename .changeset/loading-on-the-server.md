---
"fyrqo": patch
---

Changes (State): on the server, a `resource()` without `initial` is `loading`, as it is in the browser until the first answer. `status` is `'loading'` and `loading` is `true` there. So `<Show when={!forecast.loading.value} fallback={<Skeleton />}>` sends the skeleton in the page's HTML. Before, `status` was `'idle'` on the server: the page came with the finished view, without its data, and changed to the skeleton as the island started. A resource with `initial`, and one whose source has nothing to fetch, are as before.

**What to do:** nothing in most apps. If a page should show something else than its placeholder to search engines and without JavaScript, load the data in a `loader` and pass it as `initial`.
