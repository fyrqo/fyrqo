---
'fyrqo': patch
---

Changes (Pages): a handler next to a spread or inside it (`<div {...rest} onClick={open}>`) now behaves like one that stands alone. The handler of the inner element runs first, and `event.stopPropagation()` in it keeps the outer ones from running, so a "Delete" button in such a card no longer opens the card too. Handlers in a spread now need their element in the document, as all others do, and run after listeners you add yourself with `addEventListener`.

`onTouchStart` and `onTouchMove` attach to their element everywhere, so `event.preventDefault()` in them holds back scrolling. Such a handler can delay scrolling on its element. If you only want to follow a finger, use `onPointerDown` and `onPointerMove` with the CSS property `touch-action`.

Handlers also run in elements you put into an open shadow root. In development, a live update no longer makes a click run its handler twice on pages that stream.
