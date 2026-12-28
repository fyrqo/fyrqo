---
'fyrqo': patch
---

On Node, a request with a body no longer has all of its headers put into a `Headers` object only for the server to look at one or two of them. A small checked JSON body takes about 2% less time of the processor.

<!-- docs: none, nothing that an app sees changes -->
