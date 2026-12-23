---
"fyrqo": patch
---

Changes (Servers): the files in `/.well-known/` (`security.txt`, `apple-app-site-association`, what a plugin writes there) are served, on Cloudflare too where only the paths of files go past the app. They got a 404 without `server.static.dotfiles`. Any other name that begins with a dot still does, also inside that folder.
