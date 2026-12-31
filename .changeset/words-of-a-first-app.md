---
'fyrqo': patch
---

- With `app.trailingSlash: 'always'`, `og:url` is the address with the slash. The other one only redirects.
- `css.split` warns about two files only when both set the same property of a selector, and names it. Two components with private properties of their own on `:root` are no conflict.
- The types of a service know its `worker.ts`, which an editor checked with no types of the app.
- A card of `og` keeps a `;` inside of a text or a `url(…)` in its styles.
- A build over `budgets.clientJs` names the pages and files with the most JavaScript, and `budgets.pageJs`, the limit for one page.
- `fyrqo doctor` compares the route types with the routes, not their dates. After an edit of a page it said they were old, and `fyrqo sync` did not change that.
- Guides: [Bring an existing API](https://www.fyrqo.com/docs/existing-api) for one made with Hono, Express or a Worker, structured data in a page, and the Bun version that Cloudflare builds need.
