---
'fyrqo': patch
---

A call of a Duoryn function that stops after it has started another program fails at once, with its reason, on a JavaScript server as on the Rust server. It failed only at `duoryn.timeLimit`, and with one process the calls after it waited until that other program ended.
