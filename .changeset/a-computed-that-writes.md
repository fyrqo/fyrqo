---
"fyrqo": patch
---

A `computed` that sets a signal no longer leaves a reader behind. An effect or a part of a page that reads two computeds, of which the second sets a signal that the first depends on, kept the first one's old value, also after later changes.

Changes (State): two computeds that each set what the other one reads, and never agree, stop with the error `Reactive cycle` for whatever reads both: an effect, a part of a page or another computed. It names the code that reads them. Before, the reader got what they had after one round, and could miss later changes.

**What to do:** let one of the two only read. A value that follows from other values needs no signal: `const total = computed(() => price.value * amount.value)`.
