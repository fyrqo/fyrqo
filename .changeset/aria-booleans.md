---
'@fyrqo/dom': patch
'@fyrqo/server': patch
---

Boolean ARIA attributes are written as `"true"` and `"false"`, on the server and in the browser: `aria-pressed={false}` is a toggle that is off, where it used to drop the attribute (no toggle at all) and `true` gave an empty value.
