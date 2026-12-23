---
"fyrqo": patch
---

Changes (API): `file()` derives `Last-Modified` and the ETag from size and date only when the date is known.

**What to do** on Bun:

- A generated blob such as `file(new Blob([csv]))` now sends no validator, so a new report is never answered with `304`. Pass `etag` or `lastModified` to keep conditional requests. An upload and a date in the future are treated the same way.
- A `Bun.file` object that is kept between requests is sent whole and without validators once the file has changed on disk. (Bun 1.4 sends no more of it than there was at first.) Call `Bun.file(path)` in the handler to keep ranges and `304`.
- `file(Bun.file(path))` of a missing file is an error (`500`). It was an empty `200`.
