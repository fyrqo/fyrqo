---
"fyrqo": patch
---

Changes (Languages): the plural forms of a `.po` file from another tool are read by its `Plural-Forms` header. They were taken by their position: a Latvian file showed "3 failu" for "3 faili", and in Spanish, French, Russian, Polish and others, where gettext has fewer forms, every plural message fell back to the source language. A header that cannot be read stops the build.

**What to do:** a catalog that an earlier build has already written back holds such forms in the wrong order: take the original file again.
