---
"fyrqo": patch
---

Changes (Languages): in an app with a Duoryn server, the default of an element that is not given is shown: `{props.icon ?? <Star />}` and `({ icon = <Star /> }) => …` left its place empty. An element that is looked up in a list, a table or a `Map`, as in `{icons[name]}`, no longer stops the build.
