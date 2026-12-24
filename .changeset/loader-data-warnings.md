---
"fyrqo": patch
---

Changes (Build): the warning that everything a loader returns is in the page's HTML also comes when the page gives its props to an island in another way than exporting it: `<AccountPage {...props} />`, or `export default withAuth(AccountPage)`. As before it is about components that only a hook with state makes an island.

**What to do:** return only what the page shows, pass the component only what it needs, or add `'use island'` to it if this is meant.

Changes (Build): the warning about path checks with `api.version` also counts a folder for every version (`src/routes/[version]/admin`), whose endpoints a version header reaches at a second address too. It no longer comes for a check that names both addresses, `path.startsWith('/admin') || path.startsWith('/v1/admin')` or a list with both.
