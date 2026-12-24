---
"fyrqo": patch
---

Changes (Build): a stylesheet that only browser code imports is in the app's CSS now, after the other rules, and with `css.split` in the sheet of each page that can load it. An example is the stylesheet of a dialog that an `onClick` loads with `import()`. Before, the build wrote it to a file that no page linked, so the dialog had no styles.

A stylesheet that a module imports as text, for the shadow root of an element (`import css from './card.css' with { type: 'text' }`), is that text on the server too, and its rules are no longer in the page's CSS.

Changes (Build): a stylesheet of yours with a `{`, `(`, comment or text that never ends, or with a `}` too many, stops the build with its file and line. In a stylesheet of a package it is a warning, and only the rest of that file can be lost, as in a browser. Before, the rules of the files after it were lost without a word.

**What to do:** repair the line that the message names.

A file that ends with `@layer a, b` without a `;`, with `};` or with a `// comment` no longer costs the first rule of the file after it.

`@import "/fonts/site.css"` loads the file from `public/` in the browser, as `url("/fonts/a.woff2")` does. Before, the build failed. An `@import` that browsers skip, because it is below other rules or has no quotes, is a warning.
