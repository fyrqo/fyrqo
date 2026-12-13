---
'fyrqo': minor
---

Store state handed from the server to the browser, and saved copies, use a serialized form that keeps `Date`, `Map`, `Set`, `BigInt`, `URL`, `RegExp`, `undefined`, `NaN`, `±Infinity`, `-0` and shared or circular references (RFC 0016). A value it can't keep is an error naming where it is (and, for a saved copy, the store), never dropped. Copies saved in plain JSON by an earlier version still read. The Rust runtime writes the same bytes, and now parses JSON numbers exactly as `JSON.parse` does (it could be one unit off in the last place).
