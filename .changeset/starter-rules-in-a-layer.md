---
"create-fyrqo": patch
"fyrqo": patch
---

The rules for `main` and `button` in the `src/app.css` of a new app are in `@layer base`. Your own rules and those of a design system win over them, whatever the selector. Before, the look of the starter's buttons also covered the buttons inside a design system's menus. `fyrqo add prismora` still recognizes the stylesheet of an app that an older version created.
