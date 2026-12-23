---
"fyrqo": patch
---

Client navigation treats the fields and dialogs of a component library (custom elements with a shadow root) as it treats the browser's own.

Changes (Pages): with client navigation, a custom element in a page stays when that page is answered again: after a form that was refused, and on `refresh()`. It takes what the server changed, as one in a layout does. So a field shows its error and keeps what was typed, where it started again without it. One that cannot take the change still starts again, for example when the error comes in an attribute that is not in its `observedAttributes`.

Changes (Pages): with client navigation, a field that is wrong gets the focus after its form was refused, also when its `aria-invalid="true"` is in the open shadow root of an element. Before, the focus stayed on the button.

Changes (Pages): with client navigation, a dialog or a popover in the shadow root of an element closes when a form in it was taken and led back to the page, and when a link in it leads to that page. It stays open when the form was refused, and on `refresh()`.

**What to do:** nothing for that. But a dialog in a shadow root has no entry in the history by itself. Call `historyLayer` as it opens, and Back closes it.
