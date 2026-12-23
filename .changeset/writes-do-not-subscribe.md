---
"fyrqo": patch
---

Let an effect that only writes run once. An effect that changes `reactive` state, calls `run` of a `mutation` or calls `$undo()` no longer follows what it writes, so an effect that saves on change sends one request per change. It runs again for what it reads: read a value in the effect if it must follow it.
