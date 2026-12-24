---
"fyrqo": patch
---

Changes (Languages): where all languages share one address (`routing: 'query'` and `'none'`) and a host serves the files, the client router and the language switch check the file in the reader's language like every page they fetch. After a deploy, the browser loads the new page. Before, the router put it beside the code of the version before, and one press in a component on it counted twice. The policy that came with that file counts, no longer the one of the page in the source language. And shadow roots in the server's HTML (`<template shadowrootmode>`) are there in every language. A host that does not answer for that file no longer holds a navigation for ever: after `app.navigation.fetchTimeout` the browser loads the page.
