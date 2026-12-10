# RFC 0012: Sitemaps and robots.txt, from ten pages to hundreds of millions

- Start date: 2026-12-10
- Author(s): axxra
- Status: accepted (decided by the maintainer)
- Tracking issue: —

## Summary

`sitemap: true` (opt in) gives an app sitemaps that stay correct at any size and follow what search engines and AI
crawlers actually read in 2026:

- **Sources.** Prerendered pages, and dynamic routes that list their pages from a database.
- **Splitting.** Files are split under the protocol's limits and grouped so that old content keeps the same bytes.
- **Accurate `lastmod`.** It is worked out from page content, not stamped with the build time.
- **Generation.** At build time for static sites; per file, from a cache refreshed in the background, for server
  apps, which keeps each request inside serverless time limits.
- **Incremental updates** when the app publishes or deletes content.
- **Extensions.** News and image sitemaps, and hreflang for translated sites.
- **IndexNow notifications** (Bing, Yandex and others).
- **robots.txt.** A generated one, including rules for AI crawlers, and one that closes preview deployments.

The translated sitemap from RFC 0007 becomes part of this one.

## Motivation

- **www.fyrqo.com had no sitemap.** Fyrqo writes one only for translated sites.
- **The translated one doesn't scale.** It is a single file with no limit, and the protocol allows 50,000 URLs or
  50 MB per file. Every locale is its own `<url>`: 10,000 pages in 5 languages is already over.
- **Dynamic pages are invisible.** Blogs with years of posts, stores with a catalogue in a database, and versioned
  docs have pages that are neither prerendered nor known at build time, and nothing lists them.
- **Crawlers reward accuracy.**
  - Google uses `lastmod` only when it is consistently accurate.
  - Bing uses it to decide what to recrawl for its AI answers, and skips unchanged URLs.
  - Both ignore `changefreq` and `priority`.
  - A sitemap that changes on every deploy, or stamps every URL with the build date, teaches crawlers to ignore it.
- **Serverless limits.** Workers and functions have CPU and time limits that one sitemap of a million rows does not
  fit in.

## What crawlers do (the constraints this design follows)

| Rule | Source |
| --- | --- |
| At most 50,000 URLs and 50 MB (uncompressed) per sitemap file. | sitemaps.org; Google |
| At most 50,000 sitemaps per index. An index can't list other indexes. | sitemaps.org; Google |
| Up to 500 index files per site in Search Console, so several indexes in robots.txt go further. | Google |
| A file covers only URLs under its own folder, unless submitted through robots.txt or Search Console. Child files must sit next to or below their index. | Google |
| Absolute, canonical URLs only, UTF-8, entity-escaped. No URLs that are blocked, `noindex`, redirected or erroring. | Google |
| `lastmod` must reflect the last significant change of the page (W3C datetime). `changefreq`/`priority` are ignored. | Google; Bing (2025) |
| Google's ping endpoint is retired. Changes are found by re-reading sitemaps (the index's `lastmod`), through Search Console, or, for Bing and others, through IndexNow (up to 10,000 URLs per request). | Google; Bing; indexnow.org |
| News sitemaps hold only articles from the last two days, at most 1,000 per file. | Google News |
| Up to 1,000 images per `<url>` in an image sitemap. | Google |
| hreflang in a sitemap: every URL lists all its alternates, itself included. Each alternate also appears as its own `<url>`. | Google |
| AI crawlers (GPTBot, ClaudeBot, PerplexityBot, …) and AI-use tokens (Google-Extended, Applebot-Extended) obey robots.txt user-agent groups. | vendors' docs |

## Detailed design

### Turning it on

```ts
// fyrqo.config.ts
export default defineConfig({
  site: 'https://www.acme.dev', // one origin for sitemaps, robots.txt, link previews and translated links
  sitemap: true,
})
```

- **Off by default.** A sitemap publishes a crawl list. An admin app, an API or a staging deployment should not do
  that by accident.
- **The starter turns it on**, with `site` from `create-fyrqo`'s questions.
- **`site` is the origin for everything.** It is new at the top level; `og.site` and `i18n.site` keep working,
  deprecated, and default to it.
- **Missing `site` is a build error** when `sitemap` is on.

The object form:

```ts
sitemap: {
  exclude: ['/admin/**', '/drafts/**'],  // route-rule patterns
  chunk: 10_000,                          // URLs per file (≤ 50,000); also cut before 50 MB
  lastmod: 'content',                     // 'content' (default) | 'none'
  revalidate: 3600,                       // seconds a server-made file is served before a background refresh
  news: { name: 'Acme Daily', language: 'en' },  // turns on /sitemap-news.xml
  indexNow: { key: env('INDEXNOW_KEY') },        // notify IndexNow engines of changed URLs
}
```

### Where URLs come from

**1. Prerendered pages.** Every page `fyrqo build` writes, including each dynamic route's `entries()`.

**2. Dynamic routes, with a `sitemap` export.** It comes in two forms. The short form is an async generator, for
build time and for routes of up to a few hundred thousand rows:

```ts
// src/routes/blog/[slug]/+page.tsx
export async function* sitemap(ctx: SitemapContext<'/blog/[slug]'>) {
  for await (const p of ctx.db.query('select slug, updated, year from posts where published order by id'))
    yield { params: { slug: p.slug }, lastmod: p.updated, group: String(p.year) }
}
```

The paged form is for any size, and for server apps whose requests have time limits. Each file is one call, so
no request lists more than `chunk` rows:

```ts
export const sitemap = defineSitemap<'/products/[id]'>({
  // Optional: the groups and when each last changed (one cheap query). Groups are file names, so they stay stable.
  groups: (ctx) => ctx.db.query('select category as name, max(updated) as lastmod from products group by category'),
  // One page of a group, by cursor: never by offset, which shifts when rows are added.
  entries: (ctx, { group, after, limit }) =>
    ctx.db.query('select id, updated from products where category = ? and id > ? order by id limit ?', [group, after ?? 0, limit]),
  // Each row → entry; `cursor` is where the next page starts.
  entry: (row) => ({ params: { id: String(row.id) }, lastmod: row.updated, cursor: row.id }),
})
```

`params` is typed from the route id (RFC 0004). A dynamic route with neither `entries()` nor `sitemap` is left
out, and `fyrqo build` names it once.

**3. Extra URLs**, for things that are not routes (files in `public/`, another app on the same host):
`sitemap: { extra: () => [...] }`, in the same entry shape with `path` instead of `params`.

### Entries

```ts
interface SitemapEntry {
  params?: Record<string, string>   // route's own sitemap; extra() uses `path`
  path?: string
  lastmod?: Date | string           // the content's last significant change
  group?: string                    // the file it belongs to
  images?: { loc: string; title?: string }[]  // ≤ 1,000
  news?: { title: string; published: Date | string }  // news sitemap, if `news` is on
}
```

**Each URL is checked before it is written.** It is:

- built from `site` with the app's trailing-slash rule;
- percent-encoded (RFC 3986), with an IDN host in punycode, then XML-escaped;
- at most 2,048 characters.

**An entry is skipped with a warning when:**

- the router would send its URL to a different route (overlapping patterns);
- `exclude` matches it;
- it is a prerendered page whose HTML says `noindex` (meta or `X-Robots-Tag`);
- its canonical link points elsewhere;
- it redirects.

Pages behind a login are the app's to exclude: only its hooks know them.

**Duplicates.** URLs from prerendered pages and `extra()` are deduplicated in memory, because they are few. Route
URLs are unique by construction: one route, distinct params, and the router check above. So millions of rows never
need a set held in memory.

### `lastmod` that crawlers can trust

- **Dynamic routes:** the app's `lastmod`, written as a W3C datetime with its zone. Nothing is written when the app
  gives none.
- **Prerendered pages (`lastmod: 'content'`):**
  - Fyrqo hashes each page's main content (the `<main>` element, or the body without scripts) at build.
  - It keeps a manifest of hash and date per URL in the build cache.
  - The date changes only when the hash does.
  - Without a cache (a fresh CI machine), it reads the dates back from the live sitemap at `site`, so a deploy that
    changes nothing changes no `lastmod`.
  - The first build of a site writes none.
- **Never the build time.**

### Files

Every file sits at the root, next to the index, so each one covers the whole site without relying on
cross-submission:

```
/sitemap.xml                   the index (or the only file, for a small site)
/sitemap-pages.xml             prerendered pages and extra()
/sitemap-blog-2019.xml         /blog/[slug], group "2019"
/sitemap-blog-2026-1.xml       a group over `chunk` is cut in cursor order
/sitemap-blog-2026-2.xml
/sitemap-products-shoes-1.xml
/sitemap-news.xml              last two days, ≤ 1,000 (if `news`)
```

- **Names.** The route id gives the first part (`/blog/[slug]` → `blog`), and the group and part number follow.
  Names are slugged, and kept unique with a short hash on collision.
- **Index.** Each child's `<lastmod>` is the newest `lastmod` inside it. Crawlers re-read only files whose
  `lastmod` moved.
- **Stable files.** A file's bytes change only when one of its URLs is added, removed or changed. With a `group`
  (a year, a category), publishing rewrites one file. Without one, rows are cut in cursor order, oldest first, so
  new rows land in the last file. `fyrqo build` warns when all of a route's files changed between two builds,
  because that means an unstable order.
- **Limits.** `chunk` defaults to 10,000. A file is also cut before 50 MB (bytes are counted as they are written,
  since hreflang and images make URLs large). Past 50,000 files, Fyrqo writes `/sitemap.xml`,
  `/sitemap-index-2.xml`, …, all listed in robots.txt (the protocol has no nested indexes). That is 500 million
  URLs per index at the default size.
- **Memory.** Entries stream from source to file and are never collected. Fyrqo keeps only each file's count,
  newest `lastmod` and hash. A million URLs build in constant memory.
- **Translated sites.** Each locale URL is its own `<url>` with every alternate as `xhtml:link`. The chunk counts
  `<url>` elements, so 5 locales fill a file five times as fast. With per-locale hosts, each host gets its own
  robots.txt and index, listing only its URLs.

### When files are made

- **Static output.** `fyrqo build` writes every file. Files whose bytes did not change keep their old hash, so
  hosts and crawlers see them as unchanged.
- **Server apps.** The server answers `/sitemap.xml` and `/sitemap-*.xml`:
  - The index runs only the cheap `groups()` queries (or reads the last listing).
  - A child file runs one `entries()` page, or one generator range, for that file alone. No request lists the
    whole site, and each fits a Worker's limits.
  - Files are kept in the [cache](/docs/caching) (`ctx.kv` where the adapter has one, memory otherwise) and served
    with `ETag` and `Last-Modified`. After `revalidate` seconds, the next request gets the cached copy while a
    fresh one is made in the background, as ISR does.
- **Failure never publishes a broken sitemap.** If a generator throws or times out, the last good file stays
  served and the error is logged. A build fails instead of writing a partial set. An index is switched only after
  the files it lists exist.
- **Incremental updates.** `import { sitemap } from 'fyrqo/server'`, then
  `await sitemap.changed('/blog/[slug]', { group: '2026', urls: ['/blog/new-post'] })`
  after publishing (or deleting). This drops that file and the index from the cache, so they are rebuilt on the
  next request, and notifies IndexNow when it is on. On Cloudflare, a cron trigger can call `sitemap.refresh()` to
  rebuild ahead of crawlers.
- **Headers.** Files are served with:
  - `Content-Type: application/xml; charset=utf-8`;
  - compression by the host (Brotli or gzip);
  - `X-Robots-Tag: noindex`, so the files themselves don't show up in results;
  - `HEAD` and 304 support.

  No `.xml.gz` files: every host Fyrqo deploys to compresses on the fly.
- **Both runtimes produce the same bytes** (a parity test). Rust apps write `sitemap` in portable TS, or as a Rust
  function with `#[fyrqo::export]`.

### Telling crawlers

- **robots.txt.** It lists every index (`Sitemap: https://www.acme.dev/sitemap.xml`).
- **IndexNow (opt in).** URLs whose `lastmod` changed, or that were removed, are sent to `api.indexnow.org`:
  - after `fyrqo build` (or deploy), and from `sitemap.changed()`;
  - in batches of 10,000;
  - with the key file served at `/<key>.txt`.

  Google doesn't take part. It reads sitemaps, and Search Console's API can submit an index for teams that want to.
- **No pings.** Google's ping endpoint is retired, and Bing's ping is replaced by IndexNow.

### robots.txt

- **Generated when the app has no `public/robots.txt` and `sitemap` is on:**

  ```ts
  robots: {
    rules: [{ agent: '*', allow: '/', disallow: ['/admin/'] }],
    ai: 'allow',   // 'allow' | 'disallow' | { GPTBot: 'disallow', 'Google-Extended': 'allow', … }
  }
  ```

  - `ai` writes user-agent groups for the AI crawlers and AI-use tokens Fyrqo knows. The list is in
    `packages/config` and is updated with releases.
  - `Sitemap:` lines are added automatically.
- **An app's own robots.txt is never edited.** `fyrqo build` warns if it has no `Sitemap:` line, or if it blocks a
  path the sitemap lists.
- **Preview and staging deployments get `Disallow: /`, `X-Robots-Tag: noindex` and no sitemap.** Fyrqo detects
  them from the adapter's environment (Cloudflare Pages branch, `VERCEL_ENV`, Netlify's `CONTEXT`), or at runtime
  when the request's host is not `site`'s.
- **Hosts that rewrite robots.txt.** Cloudflare's managed robots.txt prepends its content signals to the app's
  file. Fyrqo's file stays valid after that, and the docs explain the interplay.

### Checks

`fyrqo build` and `fyrqo check` (RFC 0011) report:

- `sitemap` on without `site`;
- dynamic routes missing from the sitemap;
- params that don't match their route (a type error first);
- skipped entries, with the reason;
- a URL over 2,048 characters;
- robots.txt blocking a listed URL;
- unstable files between builds;
- a news entry older than two days (dropped);
- more than 1,000 images on a URL.

`fyrqo sitemap` prints, per file, the URL count, size and newest `lastmod`. This matters because enterprises
watch indexing per segment: Search Console reports indexed and submitted counts per sitemap file, which is the
reason to group by content type.

## Cost

- **New API:** two options (`sitemap`, `robots`), one top-level origin (`site`), one route export (`sitemap`,
  with `defineSitemap`), and one server API (`sitemap.changed` / `refresh`).
- **New paths:** the server answers the sitemap paths, robots.txt and the IndexNow key file when they are on.
- **Moved code:** the translated sitemap moves here and gains splitting, the index and the rest; its URLs are
  otherwise unchanged.
- **Tests:**
  - XML validated against the sitemaps.org schemas, including the news, image and xhtml extensions.
  - Volume and memory: 1.2 million generated entries build in flat memory, and the expected files and index
    appear.
  - Stability: appending a row rewrites one file; an unchanged rebuild rewrites none.
  - Scale edges:
    - cut at 50 MB with hreflang-heavy entries;
    - over 50,000 files, giving several indexes;
    - Unicode, IDN and reserved characters in paths.
  - Failure paths:
    - a failing generator keeps the old files;
    - the paged form never exceeds `chunk` rows per request;
    - `revalidate` and `changed()` on Bun, Node, Deno, Cloudflare (KV) and Rust.
  - Robots and notifications:
    - preview deployments are closed;
    - IndexNow batching, against a mock endpoint;
    - TS ↔ Rust parity.

## Alternatives

- **On by default.** Simpler for public sites, but it publishes a crawl list for apps that never wanted one. Apps
  opt in, and the starter opts in.
- **One file up to 50,000 URLs.** A 40 MB file that changes with every post is re-read whole by every crawler.
- **Group by date automatically.** Right for blogs, wrong for catalogues and docs. `group` is one field, and says
  what the app means.
- **Nested folders (`/sitemaps/blog/2019.xml`).** Tidier, but those files depend on cross-submission to cover URLs
  outside their folder. Root files don't.
- **`lastmod` = build time.** Easy, and exactly what Google and Bing say makes them distrust the field.
- **Offset pagination.** Simple, but adding a row shifts every later page into another file, and large offsets are
  slow in most databases. Cursors avoid both.
- **A plugin or a separate package.** Against RFC 0010, and the server half needs the runtime.

## Adoption

Additive. Apps opt in with `site` and `sitemap: true`. Translated apps that rely on today's automatic sitemap get
it through `sitemap: true`, and `fyrqo build` says so until they add it. www.fyrqo.com replaces its own sitemap script
with the option.

The work ships in this order:

1. Build-time sitemaps with content `lastmod` and robots.txt.
2. Server files, cache and `changed()`.
3. News and image sitemaps, and IndexNow.
4. Rust parity throughout.

New docs page: `docs/guide/sitemaps.md`, linked from SEO, rendering and i18n.

## Unresolved questions

- Video sitemaps (`<video:video>`): an `extra` field per entry, if asked for.
- Whether `fyrqo sitemap submit` should call Search Console's API, which needs a Google service account.
