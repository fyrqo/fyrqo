---
'fyrqo': patch
---

Functions on tags, as in `<p title={() => name.value}>{() => name.value}</p>`, are drawn by the servers in Rust and Duoryn.
Before, the Rust server sent such an island empty and left it to the browser, and a Duoryn server left the page to
JavaScript.
