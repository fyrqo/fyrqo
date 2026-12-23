---
"fyrqo": patch
---

Route lists cover realtime channels.

Changes (Apps): `backend.routes` and the `routes` of a named app decide about realtime channels too, at `/_fyrqo/ch/<name>`. So do the lists a server starts with (`--include`, `--exclude`, `FYRQO_ROUTES_INCLUDE`, `FYRQO_ROUTES_EXCLUDE`). A channel they leave out isn't built, and answers 404. Before, each named app of a shared `src` served all channels. The build and `fyrqo routes` say which channels an app serves.

**What to do:** in an app with channels and an `include` list, add the channels its pages use to the list: `/_fyrqo/ch/chat`, or `/_fyrqo/ch` for all of them. Do the same for a list that a server starts with. An app with only an `exclude` list goes on as before.
