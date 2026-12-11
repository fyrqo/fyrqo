---
'fyrqo': patch
---

Seven fixes. Found by the GPT audit of 2026-12-11, findings 33, 36, 37, 39, 40, 45 and 52.

- **ISR** (33): a page render that began before `revalidatePath()` no longer puts its result in the cache after it, in the TS and the Rust runtime. Its visitor gets the page it read; the next request renders the page again. This covers the path, its query-string variants and its copies in other locales.
- **Cloudflare Pages** (36): a folder is excluded from the Function as a whole only when no route can match a URL inside it. `assetsPrefix: '/brand/assets/'` no longer hides the page at `/brand/profile`, and `public/blog/cover.png` no longer hides `/blog/[slug]`. Files now come before prerendered pages in `_routes.json`, and a shared folder with more files than the 100 rules allow is excluded as a whole with a build warning that names it.
- **Persisted stores** (37): a field changed before an asynchronous storage read finishes is kept, merged with what the read returns, and saved.
- **Persisted stores across tabs** (52): two tabs that change different fields of one store inside the save delay both keep both changes, and a field both changed ends with one value everywhere, also after a reload. Tabs now send the changed fields with a timestamp; a tab still running the previous version ignores the new messages (and the other way round) until it reloads.
- **`--root`** (39): `fyrqo build --root apps/site` reads the `.env` files of `apps/site`, as a build run from that folder does, instead of the ones in the folder the command was run from. Variables of the real environment still win.
- **`workDir` inside `srcDir`** (40): generated files there are no longer read as sources by the build's JavaScript check, and `fyrqo dev` no longer rebuilds because of its own output.
- **tsconfig** (45): two presets that extend the same base are no longer reported as a tsconfig that extends itself.
