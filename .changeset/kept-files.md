---
'fyrqo': patch
---

The Rust server keeps the small files that visitors ask for again and again in up to 1/64 of its memory (of the machine or the container): 32 MB of 2 GB, 1 GB of 64 GB. It was 32 MB on every machine, split between the threads, so that a machine with many processors kept no file above some hundred kilobytes. With 200 files of 20 KB in turn, an answer takes 24% less time of the processor on a machine with 16 threads.

<!-- docs: none, the server does this by itself -->
