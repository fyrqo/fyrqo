---
"fyrqo": patch
---

Changes (State): a copy that `resource` saves under a `cacheKey` is used only by the browser code that saved it. After a release that changes the code of your islands, a returning visitor starts without the old copy and gets the data from the server. Before, an island whose answer had got another shape started with the old one, and could fail on every visit. Copies that an older Fyrqo saved are not used either.

**What to do:** nothing. To keep the copies over releases, give the resource a `version` of your own, and raise it when the shape of the data changes: `resource(getNews, { cacheKey: 'news', version: 1 })`.

Changes (State): the storage keeps at most `maxEntries` copies of a `resource` with a `cacheKey` and a source (default 100), the newest ones. Before, a search box kept the result of every search, until the storage was full and nothing else could be saved. The names of the copies are in an entry of their own, such as `resource:search:`.

**What to do:** nothing in most apps. Raise `maxEntries` if visitors need more than the last 100 results, and lower it for large answers. Client code: 0.1 KB more (Brotli) for apps that use `resource`.
