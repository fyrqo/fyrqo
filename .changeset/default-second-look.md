---
'fyrqo': patch
---

A schema whose `default` does not fit its own rules gives the same errors every time. With `allOf` and a `$ref` that leads to it twice, TypeScript and Rust reported the wrong default for some values and stayed silent for others, and the checks that `fyrqo build` prints always reported it. Now all of them do.

<!-- docs: none, a wrong result repaired -->
