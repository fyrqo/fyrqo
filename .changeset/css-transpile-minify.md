---
'fyrqo': patch
---

`css.transpile: true` sends the stylesheets through Bun's bundler again, which lowers them for Chrome 80 and Safari 14 as before 0.11.3; by default CSS is still served as written. `css.minify: false` keeps comments and whitespace in production stylesheets.
