---
"fyrqo": patch
---

Changes (Languages): a corrected translation survives a Git merge in which the other branch removed its text. The catalog then holds the message twice, in use and as removed text (`#~`), and the next `fyrqo dev`, `fyrqo build` or `fyrqo i18n extract` wrote the old translation over the correction. Now the entry in use counts. The removed one is taken only where it holds a translation a person approved and the one in use is a draft or empty.
