---
"fyrqo": patch
---

Changes (Languages): the comments above the header of a `.po` file stay: who translates it, under which license. Every build that changed the file left them out.

Changes (Languages): a catalog that is not UTF-8 stops the build with its name. Its accented letters were read as `�`, shown on the page and written back into the file.

**What to do:** save such a catalog as UTF-8. Where a build has already written it back, take the original file again.

Changes (Languages): a removed message whose old source had a context (`#~| msgctxt`) is written as gettext writes it. In a catalog that several services share, such an entry could not be read by the next build.
