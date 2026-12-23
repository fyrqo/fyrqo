---
'fyrqo': patch
---

`compression()` on the Rust server compresses a file once and keeps one copy of it, whatever query or spelling its URL has. This happens beside the requests: other visitors no longer wait while a large file is compressed. Whoever asks for a file first waits one second at most for its copy, and then gets the file at the `dynamic` quality. Files without a hash in their name are kept too, so they are no longer compressed for every visitor.

On both runtimes the copies of files in memory now have a limit: about 64 MB together, or 64 KB for each of your `cacheEntries` when you set more than 1,000. The Rust server keeps copies of pages apart from them, with a limit of the same size. `cacheEntries: 0` keeps no copy and gives every answer the `dynamic` quality.
