---
"fyrqo": patch
---

The browser file of a page or a layout holds the file's islands and what they need, and nothing else of the file. Every option stays on the server, `before`, `after` and `rules` included, and so do the page's markup, its other exports, its comments, and each branch at the top of the file that only a server takes (`if (typeof window === 'undefined') { … }`). A page with an island may use hooks that import `fyrqo/server`.

Changes (Pages): a statement at the top of a page file runs in the browser only when it may change something an island of that file uses, or when it is written for the browser: it uses `window` or a hook of `fyrqo/navigation`. The build follows your app's functions for this. A package's functions are not read.

**What to do:**

- Move other browser code to an island's `onMount`, or to a module the island imports.
- Make a call of a package's function that does change its argument a statement of its own. `register(labels)` counts as a change of `labels`, and `const kinds = picklist(KINDS)` as none.

Changes (Pages): an island that uses an option of its page, such as `search` or `rules`, stops the build with the file and line. An option that changes something an island uses stops the build too.

**What to do:** put the value both need in a constant of its own, or pass it as a prop. Make the change in a statement of its own.
