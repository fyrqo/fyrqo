---
"fyrqo": patch
---

Changes (State): a component keeps its state for as long as it is shown. One that returned a fragment, a `<Show>` or a condition was made again when something in it changed, if it stood in a condition, in `.map()`, in the children of another component or in a function of `<Show>`. Its signals began anew, so a dialog that opened was gone at once. Now it is made once, wherever it stands and whatever it returns.

Changes (Pages): an app with islands loads other `client code` for it, `at most 0.2 KB more` with Brotli.
