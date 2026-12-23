---
"fyrqo": patch
---

A static export works on S3 and on GitHub Pages.

Changes (Hosts): with `app.trailingSlash: 'always'`, the static adapter writes a page to `about/index.html`, where every host looks for `/about/`. It wrote `about.html`. S3 answered `/about/` with a `404`, and other hosts redirected it to `/about`.

**What to do:** if a script of yours reads the exported pages by name, look for them in their folders.

Changes (Hosts): the static adapter writes a `.nojekyll` file. Without it, GitHub Pages leaves out folders that begin with `_`, so an export published from a branch had no scripts, styles or pictures. The guide says [what each static host needs](/docs/deployment#what-a-static-host-has-to-do).
