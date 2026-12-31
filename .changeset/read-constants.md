---
'fyrqo': minor
---

A constant that an app only reads, such as a table of icons behind `paths[name]`, stays in the Duoryn server, whatever other
code of the app does to objects that look like it. Before, one line such as `store[key] = value` in any file could keep the
pages that read the table in JavaScript.

<!-- docs: none, the guide describes the rule for constants that may be changed, which stays the same -->
