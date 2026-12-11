---
'fyrqo': patch
---

Hydration no longer writes a `style` the server already wrote: every element with a bound or spread `style` had it set again as its island started, with the same text, which a MutationObserver reports and the browser recalculates styles for.
