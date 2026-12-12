---
'fyrqo': patch
---

What is chosen inside an open menu, dialog or drawer stays chosen (client navigation).

The client router gives an open `popover`, `<dialog>` or `historyLayer` a history entry, so Back closes it, and steps back over that entry when the overlay is closed another way. That step arrives a moment later. A link followed by the same click that closed the menu raced it: when the new page arrived first (a page fetched ahead, or a fast server), the router wrote the page's entry over the menu's, and the late step then walked back out of it. **Before:** the visitor chose "Changelog" in a header menu, saw it, and a moment later was on the page they came from again, with the changelog one Forward away. The same happened to a form sent from a dialog that closes on submit, to a link on the page clicked while a menu was open (the click dismisses the menu), and to a link in a drawer that lets go of its `historyLayer` as it closes. **Now:** the navigation waits for that step, and the page chosen gets one entry on top of the page it was chosen on. Back from it is that page with the overlay closed, Forward is the page chosen.

Three neighbours of it are fixed with it:

- **A menu inside a drawer.** A link in the inner overlay left the outer one's entry in history: on the way back from the new page, one press of Back did nothing. Every entry of an open overlay is now left, in one step, before the page gets its own.
- **A link to a place on the same page (`#id`) inside an overlay.** The browser added the place's entry on top of the overlay's, a modal dialog stayed open over the place it had scrolled to, and Back led to the entry of a menu that was no longer there. The overlay is now closed and its entry left first: the page scrolls to the place, which is one entry, and `:target` matches it.
- **`refresh()` and `navigate(href, { replace: true })` while an overlay is open** replaced the overlay's entry and left the page's own under it. They now replace the page's entry.

Nothing changes for an app without overlays, and no option or export is added. A navigation out of an overlay that is still open now takes one step back in history before it writes its entry (a few milliseconds), where it used to replace the overlay's entry at once. The client router grows by 69 bytes (5394 to 5463, 5.27 KB to 5.33 KB brotli; the budget goes from 5.28 KB to 5.35 KB).
