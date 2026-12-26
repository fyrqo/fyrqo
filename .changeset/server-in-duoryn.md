---
"fyrqo": minor
---

A server in Duoryn, experimental: `fyrqo build --runtime duoryn` compiles the endpoints it can to a Duoryn program that has the public port, and starts the app's JavaScript beside it in Bun for everything else. The build lists which routes go where, and why. It runs on Linux with an x86-64 processor. New option `duoryn.workers`. See [the guide](https://www.fyrqo.com/docs/duoryn#a-server-in-duoryn).

A build with the Bun adapter that listens on a local socket now says so at its start, and no longer that it runs jobs alone.
