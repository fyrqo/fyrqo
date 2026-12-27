---
'fyrqo': patch
---

Files in `public/` whose name begins with a dot are treated alike on every host.

Changes (Hosts): the build no longer copies names in `public/` that begin with a dot (`.env`, `.git/`) to the output, so Vercel, Netlify, static hosts and a bucket don't get them either. `/.well-known/`, `.htaccess`, `.nojekyll` and `.assetsignore` are still copied. The build names what it left out.

**What to do:** set `server.static.dotfiles: true` to copy all of them.
