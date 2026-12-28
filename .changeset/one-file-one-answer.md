---
'fyrqo': patch
---

Changes (Servers): A static file that is replaced while the server runs is sent with its own date, tag and length, on Bun, Node, Deno and Rust. All of them now come from the same opened file as the bytes.

Changes (Servers): Static files cost less processor time on Bun and Node. Bun answers with a file of 2 KB about 1.8 times as often as before, and with one of 20 KB about 1.5 times. Large files are still sent without being read into memory.

Changes (Servers): On Bun, Node and Deno a slow disk, such as one over the network, no longer holds up other requests: when a few files in a row take longer than 2 ms, the next ones are read beside the server's other work for some seconds. On Bun, a file over 64 KB then goes out without `content-length`.

Changes (Servers): A static file that becomes shorter while it is read is answered with a 500. Before, the connection broke off.

Changes (Servers): On Bun, a small static file of a type that Bun does not know, such as a feed, a sitemap or a web manifest, has no `content-disposition` header any more. Bun had added `inline; filename="…"` by itself; the other servers never sent it.
