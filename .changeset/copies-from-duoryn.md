---
"fyrqo": minor
---

Changes (Languages): in an app with a Duoryn server, the program gives out the fresh copies of pages and `GET` endpoints with `revalidate`. The JavaScript makes them as before, and before `revalidatePath()` or `revalidateTag()` returns, the program has lost them too. Of such a route only the guards and hooks in front of it need a form in Duoryn. Until now the JavaScript answered every request for these routes.
