---
"fyrqo": patch
---

A store with a slow storage driver starts the write that waits as soon as the tab is hidden, not only when the page is closed. Phones often end a hidden page without another event, and the last change was lost. If the page lives on, its state is written once more after the writes that were on their way, so an older one that arrives last does not stay.
