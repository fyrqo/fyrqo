---
'fyrqo': patch
---

CSS rules come in import order, the same on every build: `src/app.css`, then the root layout, then each route by id (its layouts, then its page), each module's imports in the order they are written. Before, the order followed the bundler's parallel load order and could change between builds.
