---
"fyrqo": patch
---

Changes (Pages): with client navigation, a page with a frame in it (an embedded map, a video, a preview) keeps the history entry of a menu or a dialog that was closed. The next one that opens takes it over, and Back goes past it. Before, the router stepped back over that entry, and the frame went back too, to where it was when the menu opened. A page without a frame has no such entry, as before.

An address that the page is given while a menu or a dialog is open stays when that closes, with what your app keeps in `history.state`. Before, a filter chosen in a menu and kept with `searchParam` was lost as soon as the menu closed.

Going back two or more entries at once from a page with a menu open shows the page it leads to. Before, only the address changed.
