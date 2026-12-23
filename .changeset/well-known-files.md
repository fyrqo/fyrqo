---
"fyrqo": patch
---

Changes (Servers): the files in `/.well-known/` (`security.txt`, `apple-app-site-association`, what a plugin writes there) are served, on Cloudflare too where only the paths of files go past the app. They got a 404 without `server.static.dotfiles`. The app's own servers still answer any other name that begins with a dot with a 404, also inside that folder.
