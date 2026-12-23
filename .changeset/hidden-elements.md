---
'fyrqo': patch
---

Changes (Pages): custom elements registered in `elements` now also load when they have no box, such as a dialog, menu, popover or tooltip that the stylesheet hides until it is open. With the default `when: 'visible'` they never loaded, so their buttons did nothing. They load when the browser is idle, or at once when the element is shown or a button with `commandfor` or `popovertarget` opens it. The press is not lost: the element opens as soon as it is defined.

An element that stays hidden, for example one that your CSS shows only on phones, loads its definition when idle too. Render it only where it is used if that matters to you.
