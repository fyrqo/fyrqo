---
'fyrqo': patch
---

Changes: `fyrqo build` stops at a page, a layout, an error page, a not-found page and a `+loading` with `has no component`, and says what to write. Such a file was built until now, and the server answered 500 where it was drawn. `fyrqo dev` warns and goes on with the other pages, and `fyrqo check` lists them.

**What to do:** give each file the build names its default export. A layout that is there for its `rules` or its `guard` alone returns its children: `export default ({ children }: LayoutProps) => children`.

A `+loading` in a folder without pages no longer stops the build.
