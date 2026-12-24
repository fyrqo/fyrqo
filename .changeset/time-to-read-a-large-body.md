---
"fyrqo": patch
---

Changes (Requests): the time to read a multipart form follows its size alone. For 8 MiB with many line breaks that is about 60 ms, down from a second.

Changes (Requests): a large JSON body with very many values that a library's schema (Zod, Valibot, ArkType) refuses is answered in less time and memory: for a list with a million wrong items 16 ms and 27 MiB, down from 410 ms and 355 MiB. The answer still names a hundred wrong values in the library's words. Where that many are of the wrong type, it can leave out what only the library checks, such as a `refine`, until they are right.
