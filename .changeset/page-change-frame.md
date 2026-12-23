---
'fyrqo': patch
---

Client navigation: a click always changes the page. The page changes in the frame its animation begins with, and while a browser draws no frame (a covered window, a busy graphics process) the click seemed to do nothing until it drew again. After half a second the page now changes without the animation.

A navigation also costs the browser less. The router wrote the language and the progress to `<html>` on every navigation, and each time the browser worked out the style of every element of the page being left. The language is written when it changes, and `--fyrqo-nav-progress` from the moment `data-nav` shows the navigation. If your own progress bar reads the variable without `data-nav`, set `navigation: { showAfter: 0 }`.
