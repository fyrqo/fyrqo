---
"fyrqo": patch
---

An island that imports a custom element (`import './price-tag'`) builds with every adapter and on both runtimes. Before,
builds for Cloudflare and Vercel stopped with `HTMLElement is not defined`, also for packages that load fine on Node, and
elements of your own stopped every build. The server sends the tag and leaves out a class that needs a browser. The
element's style sheets stay.

The build warns when a page that has no island imports an element: the browser never gets its code. When other server code
needs a browser to load, the error now names the file and the imports that lead to it.
