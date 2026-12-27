---
'fyrqo': patch
---

Changes (Data): `ctx.files` on R2 refuses the keys that every other store refuses (`..`, an absolute path, an empty part, a backslash), as the Rust Worker does. So does `memoryFiles()` of `fyrqo/test`.
