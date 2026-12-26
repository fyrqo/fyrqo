---
'fyrqo': patch
---

A Rust server writes the JSON of its answers in about half the time, 0.03 ms in place of 0.07 ms for 1,000 small records: texts are copied in runs and not letter by letter, and numbers without a text of their own in between. The arguments of a call to JavaScript or to a `.duo` function are no longer copied to be checked.
