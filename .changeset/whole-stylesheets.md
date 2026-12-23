---
"fyrqo": patch
---

Changes (Build): a stylesheet that only browser code imports is in the app's CSS now, after the other rules, and with `css.split` in the sheet of each page that can load it. An example is the stylesheet of a dialog that an `onClick` loads with `import()`. Before, the build wrote it to a file that no page linked, so the dialog had no styles.

Changes (Build): a stylesheet with a `{`, `(`, comment or text that never ends, or with a `}` too many, stops the build with its file and line. Before, the rules of the files after it were lost without a word.

**What to do:** repair the line that the message names.

`@import "/fonts/site.css"` loads the file from `public/` in the browser, as `url("/fonts/a.woff2")` does. Before, the build failed. An `@import` below other rules, which browsers skip, is a warning.
