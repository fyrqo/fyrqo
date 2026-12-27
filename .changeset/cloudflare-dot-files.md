---
'fyrqo': patch
---

The Cloudflare adapter follows `server.static.dotfiles`, as every other server does.

Changes (Hosts): files in `public/` whose name begins with a dot are no longer uploaded to Cloudflare. `/.well-known/` stays.

**What to do:** set `server.static.dotfiles: true` to serve such files.
