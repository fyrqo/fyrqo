---
"fyrqo": patch
---

A server no longer starts on an address that another server has.

Changes (Servers): a server with several workers on Bun or Deno stops at its start when its port is taken, and names it, as a server with one worker does. Before, it started beside the other server, and Linux gave each of them half of the visitors. A Unix socket that another server still answers on is taken too, on every host and on the Rust server. Before, the second server removed the first one's socket file, and nobody could reach the first one any more.

**What to do:** stop the old server before you start the new one on the same address. For a release without a gap, use [blue-green deployment](/docs/blue-green), or a second address and the proxy in front of your servers.
