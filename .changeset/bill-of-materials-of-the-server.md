---
"fyrqo": patch
---

Changes (Build): the bill of materials (`fyrqo build --sbom`) lists every package whose code is in the server, or copied next to it, as `required`, with the property `fyrqo:bundle` = `server`. Before, one from `devDependencies` was `excluded`, and scanners pass over those. A workspace package without a version is listed too, with `0.0.0` and no package URL, and so are the packages that only it needs. Before, they were missing.
