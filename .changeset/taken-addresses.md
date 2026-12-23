---
"fyrqo": patch
---

A server no longer starts on an address that another server has.

Changes (Servers): a server with several workers on Bun or Deno stops at its start when its port is taken, and names it, as a server with one worker does. Before, it started beside the other server, and Linux gave each of them half of the visitors. A Unix socket that another server still answers on is taken too, on every host and on the Rust server. Before, the second server removed the first one's socket file, and nobody could reach the first one any more.

**What to do:** stop the old server before you start the new one on the same address. For a release without a gap, use [blue-green deployment](/docs/blue-green), or a second address and the proxy in front of your servers. If you started several servers on one port to use more cores, start one and set `server.workers`.

Changes (Servers): on Deno, `server.listen` with `0.0.0.0` and `[::]` on one port opens both. Before, a server with one thread stopped with "Address already in use". A Unix socket beside a port belongs to one thread, and before, each thread took it from the others.

Changes (Servers): several workers on Node keep the Unix socket that they open when a killed server left its file behind. On a busy machine, one of them could remove the new socket, and nobody could reach the server.
