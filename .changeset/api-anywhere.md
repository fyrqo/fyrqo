---
'fyrqo': minor
---

Nothing assumes an API lives under `/api` (RFC 0019). Links no longer localize a hardcoded `/api`: the build finds
the folders whose routes are all endpoints (`/api`, `/v1`, wherever they are) and both runtimes leave links to those
alone, with `i18n.unlocalized` for more. `api.base` serves every endpoint under a prefix without moving its folder
(`/v1`), while a page in the same folder stays at the folder's URL; the OpenAPI document, the typed client and both
runtimes follow it.
