---
'fyrqo': minor
---

`fyrqo/test` (RFC 0024): test an app at every level with `bun test`. `render` and `user` mount components and islands with live signals (preload `fyrqo/test/dom`), `html` and `hydrate` check the server HTML and its hydration, `createContext` calls loaders, actions and endpoints with in-memory storage, `testStore` gives a fresh store per test, `testClient` and `loadApp` call the whole app in-process with a cookie jar, and `clock` and `mockFetch` control time and the network.
