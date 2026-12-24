---
"fyrqo": patch
---

Traces reach a collector that takes small requests only.

Changes (Servers): a batch of spans that the collector refuses as too large (`413`) is sent again in halves, and later batches are that small from the start. All of it was lost before, and so was every later batch of that size.

Changes (Servers): in a span the path, the host and the user agent end after 512 characters. A few hundred requests with a user agent of several thousand characters filled a batch that a collector behind a proxy with a limit of 1 MB refused, together with the spans of everybody else.
