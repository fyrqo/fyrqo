---
'fyrqo': patch
---

Works with Duoryn 0.11.1. Until now a build with `.duo` files or `--runtime duoryn` stopped there with "this code never runs", as this release refuses a line in the generated code that the older ones let pass.

`fyrqo build --runtime duoryn` says when the installed Duoryn is older than 0.11.1. Servers made by those can keep files open when a request crashes, until they take no more clients.

Update Duoryn to 0.11.1 and build servers in Duoryn again.
