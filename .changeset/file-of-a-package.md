---
"fyrqo": patch
---

Changes (Build): when a font of `og.fonts` names a file that the installed package does not have, the build says so, with the package's version and the file it has instead. It said that the package was not installed. This happens with version 6 of `@fontsource/inter`, which has WOFF2 files alone.
