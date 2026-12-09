---
'@fyrqo/server': patch
---

A page that is itself an island (`+page.tsx`, `+error.tsx`, `+404.tsx`) comes to life at load, with a `modulepreload`, as `client:load`: it is the page's content and on screen from the start, where it used to wait for idle time and replace the server HTML after the page was ready.
