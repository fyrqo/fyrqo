---
"fyrqo": patch
"create-fyrqo": patch
---

- `fyrqo sync` and `fyrqo check` note an API of the project whose endpoints all return a plain `Response`: `createClient` then knows its addresses and not its answers. `fyrqo check` also notes an API that answers in its hooks. In the JSON of `fyrqo check` these have the level `note`, and the exit code stays 0.
- The `AGENTS.md` of a new app says how to call an API with end-to-end types.
- `fyrqo doctor` and `fyrqo check` compare the route types of a project with named apps with the routes of all of them. They said they were old, also right after `fyrqo sync`.
