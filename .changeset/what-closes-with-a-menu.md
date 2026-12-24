---
"fyrqo": patch
---

Changes (Pages): the history entry of a menu or a dialog that was closed stays if the page was given another address while it was open, if the browser follows a link to another site or fetches a file, and on a page with a frame in it (an embedded map, a video, a preview). The next one that opens takes the entry over, and Back goes past it. Before, the page always stepped back over that entry. The new address was lost, a frame went back too, to where it was when the menu opened, and in Chrome a download or a link to another site that was chosen in a menu went nowhere if the answer took longer than the step. In all other cases no entry stays, as before.

An address that the page is given while a menu or a dialog is open stays however that closes, with what your app keeps in `history.state`. (In Safari before 26.2 and Firefox before 147 it stays unless Back closes the menu.) Before, a filter chosen in a menu and kept with `searchParam` was lost as soon as the menu closed. If your app writes to the address that a dialog is open, take it away in the dialog's `close` event.

A page that was scrolled while a menu was open opens there again after Back and Forward.

Going back two or more entries at once from a page with a menu open shows the page it leads to. Before, only the address changed.
