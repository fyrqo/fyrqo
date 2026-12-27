---
'fyrqo': minor
---

Build a browser extension for Chrome and Firefox from an app or a named app: `adapter: extension({ … })` from `fyrqo/extension`. The popup, options, side panel, new tab and developer tools pages are pages of the app, with islands and stores. A background script and content scripts are compiled too, and `mount()` from `fyrqo/extension/client` draws a component into the page of another site. The build writes the manifest, a folder and a zip for each browser. See [Browser extensions](https://www.fyrqo.com/docs/extension).

An adapter can set `assetsPrefix` and `pageFiles`, and gets `ctx.browser` to compile scripts and styles of its own for the browser.
