---
'fyrqo': patch
---

`:lang(th, my)` works in Chrome. It knows only one language there and ignored such rules without a word. The CSS build and `fyrqo dev` write the list out as `:is(:lang(th), :lang(my))`, which is as specific.
