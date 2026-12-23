---
"fyrqo": patch
---

With client navigation, a custom element with a part that arrives later than the rest of the page (`<Suspense>`, `defer`) stays when another page opens, as every element of a layout does. Before, it started again on the first link, with everything in it.

Changes (Pages): the small inline script that a streamed page starts with is another one: `<script>customElements.get("fyrqo-swap")…</script>`. A `Content-Security-Policy` that Fyrqo writes has its new hash.

**What to do:** when you list that hash in a policy of your own, take the new one from `dist/security/scripts.json` (the reason there is `streaming`).
