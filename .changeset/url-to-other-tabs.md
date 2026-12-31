---
'fyrqo': patch
---

A saved store with a `URL` field keeps its tabs in step. A browser copies no `URL` to another tab: the write was saved, but the other tabs got none of its fields, the page reported a `DataCloneError`, and the next write of another tab put the old values back.

Changes (State): the `client code` of a page with a saved store sends a write that a browser can't copy to another tab in its serialized form.
