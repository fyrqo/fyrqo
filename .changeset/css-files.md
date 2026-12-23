---
"fyrqo": patch
---

Find every font and image a stylesheet names. Quotes, commas and parentheses in class names, as Tailwind writes them (`content-['']`, `bg-[url('./photo.png')]`), no longer hide the files after them, and escaped paths such as `url(./my\ photo.png)` are read as a browser reads them. The build now warns about a `url()` that browsers skip because its path needs quotes, and names the stylesheet of an unknown file type.

Read `@import"./a.css"`, comments inside an `@import`, and an `@import` without a semicolon at the end of a file. Keep the space in selectors such as `.a\: .b` when minifying. Compare Tailwind's arbitrary values correctly in the warnings of `css.split`.
