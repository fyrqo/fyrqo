---
"fyrqo": patch
---

Changes (API): the type check compares each channel with its `contract`. `fyrqo sync`, `dev` and `build` write `.fyrqo/types/channels.ts`, where `tsc` finds a missing handler, and one that takes or replies something else. With `Conn<typeof contract>` as the type of its connection, a handler can send only the events of `server`, each with its data. `fyrqo build` names what a contract has and its channel has no function for.

**What to do:** run `fyrqo sync` and then your type check. Where it finds something, correct the contract or the handler.

Changes (API): `fyrqo dev` checks what a channel sends against its contract, as it checks the answers of endpoints (`api.validateResponses`). A reply that differs fails its call with a 500 that names the fields. An event that differs goes out as before, with a line in the log.

A call whose input may be left out needs none in the client's types: `chat.rpc.history()`.
