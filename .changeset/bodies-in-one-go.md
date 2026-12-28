---
'fyrqo': patch
---

With `--runtime duoryn`, an endpoint that Duoryn answers reads a small JSON body in one go when its schema has only types, limits and lists of values: about 45% more requests per second for a `POST` with five lines, and 30% less processor time for each. What is strange about a body, such as a name that is there twice, goes the exact way as before, so the answers are the same.
