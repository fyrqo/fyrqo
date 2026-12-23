---
'fyrqo': patch
---

A click made before an island is ready now reaches only the element that was pressed. Mounting can change an island, for example when a store brings back a saved cart. Until now the click then went to whatever stood in the same position, which could be the "Remove" button of another item. It now goes to the element with the same `id`, `name` and label, in the same row of a list. When that element is gone, nothing is pressed.

Custom elements with fields of their own, such as the input, checkbox or button of a design system, can be used before their island is ready. What is typed stays there and is sent with the form, the first press on a checkbox or a submit button counts, and the island's handlers hear all of it once.

Changes (Pages): the loader in pages with islands, the inline `<script type="module"…>` that wakes each `fyrqo-island`, grows from 1.03 to 1.46 KB (Brotli), and to 1.54 KB in an app with client navigation.

**What to do:** nothing. If you wrote the hash of this script into a Content-Security-Policy yourself, write the new one.
