---
"fyrqo": patch
---

The `404.html` of a static site comes from the `+404.tsx` of the deepest folder that holds every page. An app whose pages are all under `/admin` has it in `routes/admin/+404.tsx`, and the host got an almost empty page of 200 bytes instead, without a word from the build.
