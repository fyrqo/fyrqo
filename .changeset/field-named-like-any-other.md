---
"fyrqo": patch
---

A field named `__proto__` is a field like any other in a schema, also in the OpenAPI document.

Changes (API): an RPC contract whose message has a field `__proto__` stops with `Invalid RPC field __proto__`, because a field name of Protobuf begins with a letter. It was accepted until now, and the field was left out of the message without a word.
