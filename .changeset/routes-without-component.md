---
'fyrqo': patch
---

Changes (Build): `fyrqo build` stops at a page and a layout that has no component, with `has no component` and what to write. Such a file was built until now, and the server answered 500 where it was drawn. Where your app can do without the component, the build warns and goes on: at a page whose `loader`, `action`, `guard` or `before` can answer for it, with a redirect for example, and at an error page or a not-found page, for which the server sends its plain one. `fyrqo dev` warns at all of them, and `fyrqo check` lists them.

**What to do:** give each file the build names its default export. A layout that is there for its `rules` or its `guard` alone returns its children: `export default ({ children }: LayoutProps) => children`.

A `+loading` without a component stops the build with the same message, and one in a folder without pages no longer stops it.
