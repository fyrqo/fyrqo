---
"fyrqo": patch
---

Pictures from other sites go through the image CDN of Vercel, and only those that `images.remote` names.

Changes (Hosts): the Vercel adapter writes `images.remote` as the regular expressions that Vercel reads. It wrote the patterns as they stand in the config, and Vercel cannot read `/uploads/**` as an expression. An expression holds for the whole host and the whole path.

Changes (Hosts): the build for Vercel sets up image conversion also when only a single `<Image>` has `loader="vercel"`, or when just `images.remote` is set. Those addresses answered with a `404` unless `images.loader` was `'vercel'`.

Changes (Hosts): on Netlify, a `*` in the host of an `images.remote` pattern stays within the host, and one in the path within its segment.

**What to do:** on Netlify, build once and put the printed `remote_images` line into your `netlify.toml`.
