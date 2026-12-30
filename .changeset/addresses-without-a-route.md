---
"fyrqo": minor
---

Changes (Languages): in Duoryn, the program answers addresses without a route itself, which until now went to the JavaScript each time. It draws your `+404.tsx` or `+error.tsx` in its layouts, sends the plain page of an app without one, and answers with JSON where no HTML is asked for. An error page that is an island, that has a `head` as a function or that stands in a layout with a guard or hooks is drawn by the JavaScript as before, and the build says so.
