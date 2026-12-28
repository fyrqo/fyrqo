---
'fyrqo': patch
---

A JSON body with half of a character (`"\ud83c"`) or with a number beyond all numbers (`1e400`), sent to an endpoint in Rust behind the TypeScript server, gets a 400, as it does from the Rust server. It was a 500.

<!-- docs: none, a wrong status repaired -->
