---
"fyrqo": patch
---

Changes (Pages): in an app with the client router, the small inline script that starts islands has another short name in it: `<script type="module"…requestIdleCallback…</script>`. It does the same. A policy that Fyrqo writes has its new hash.

**What to do:** when you list that hash in a policy of your own, take the new one from `dist/security/scripts.json` (the reason there is `loader`).
