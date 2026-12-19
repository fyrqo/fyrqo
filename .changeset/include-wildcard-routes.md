---
'fyrqo': patch
'create-fyrqo': patch
---

Keep endpoints such as `/api/v1/status` when a build includes `/api/*/status`. The route report, generated service types and both runtime builds now account for literal, optional and rest segments when applying wildcard filters. Selecting a specific URL on a dynamic page keeps HTML errors available on both servers. A trailing `/**` covers descendants even with `exact: true`. Single-segment wildcards now require a nonempty segment on both runtimes, including for the root path. The starter uses the same rule when it decides which examples to generate.
