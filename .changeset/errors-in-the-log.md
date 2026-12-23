---
"fyrqo": patch
---

Changes (Servers): in production, the log says why something failed: the `cause` of an error, its `code` and the `errors` of an `AggregateError` follow its stack. `TypeError: fetch failed` stood there alone, without the refused connection behind it.

Changes (Servers): a line break or another control character in the message of an error is written out (`\n`) in the log, on both servers. A message that repeats what a visitor sent could begin a line of its own, and a program that reads the log took that line for an entry.

Changes (Servers): with `logs()` in its JSON format, an unexpected error is one line `{"error":{…}}` on standard error, with the request's id, the route, the message, the stack and the causes. It was a text of many lines. On the Rust server so is an error in a channel's function, also in an app without `handleError`.

**What to do:** where a program looks for `[fyrqo] route …` in the log, let it look for `{"error":` too. `logs({ format: 'text' })`, and a server without `logs()`, keep the text.

Changes (Servers): the error of a refresh behind an old copy (`revalidate`) names the page without its query, on both servers: `regenerating example.com/orders failed`. What a visitor sent in the query, such as a key, stood in the log as it was.
