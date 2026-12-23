---
"fyrqo": patch
---

Changes (Hosts): the header rules a build writes for Cloudflare, Netlify and Vercel hold for an address with `+`, `&`, `@`, `$`, `=` or a bracket in both its spellings. Cloudflare sends a visitor of `/tags/c++` on to `/tags/c%2B%2B`, and the rules named only the first: such a page was sent without the `headers` and the `security` rules for its own address, and a prerendered endpoint of such a name without its type too.
