---
"fyrqo": minor
---

Two static apps can share one address: `services: { admin: { into: 'web' } }`. `fyrqo build` puts the pages, files, header rules, redirects, 404 page and sitemap of `admin` into the build of `web`, each with its own security policy. `fyrqo preview web` serves both.
