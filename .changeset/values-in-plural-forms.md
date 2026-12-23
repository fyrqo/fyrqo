---
"fyrqo": patch
---

Changes (Languages): the forms of `plural()` can hold other values: ``plural(n, { one: `# file in ${folder}`, other: `# files in ${folder}` })`` is one message with the slot `{folder}`. Such a call was left out of the catalogs and showed the source language on every page.

Changes (Languages): a form with `{name}`, `<0>` or `\` in its text shows them as written, on both servers. They were read as a slot, a tag and an escape, and lost. In the catalogs `{`, `<` and `\` of a form are escaped now, as in every other message.

**What to do:** run `fyrqo i18n extract`; the old translation of a form with one of these marks is kept as `fuzzy` until it is confirmed.

Changes (Languages): the build and `fyrqo i18n` name, with file and line, what looks translated and is not: a `plural()` whose forms are not written in the call, and `message()`, `plural()` and `/* @i18n */` in a `.ts` or `.js` file that `i18n.scripts` does not cover.

**What to do:** add the file to `i18n.scripts`, or mark the call with `/* @i18n-ignore */`.
