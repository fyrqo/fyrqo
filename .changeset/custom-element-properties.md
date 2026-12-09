---
"@fyrqo/dom": patch
"@fyrqo/server": patch
---

An object or array given to a custom element is set as its property (`<pm-chart data={rows}>`, `<pm-theme-settings controller={controller}>`), as in Svelte and React 19; strings, numbers and booleans stay attributes. Server rendering leaves such values out of the HTML instead of writing `[object Object]`.
