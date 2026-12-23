---
"fyrqo": patch
---

Changes (API): in a call with `peer()`, either side can add a track or a data channel at any time. Before, a camera that only the side with `initiator: false` turned on never reached the other one. When both sides add something in the same moment, the offer of the side with `initiator: true` goes first. The other side also leaves it the first offer of the call, for a second. The native Rust `Peer` keeps to that too: it gives no answer to an offer that crosses its own, where it failed with an error.

**What to do:** give `initiator: true` to one side only, and `initiator: false` to a browser whose Rust `Peer` sends offers too.
