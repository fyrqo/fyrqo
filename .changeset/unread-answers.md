---
"fyrqo": patch
---

A client that stops reading an answer no longer keeps its connection.

Changes (Servers): a client that takes nothing of an answer for `server.limits.requestTimeout` (60 seconds) loses its connection, on Node and on the Rust server. On Bun 1.5 and newer this holds for static files, and comes up to three times as late. Before, the connection and what waited in it stayed for as long as the client did. A slow client keeps its connection, and so does one whose stream has nothing to send.

**What to do:** if your app sends files of more than 1 GB through nginx, set `proxy_max_temp_file_size 0;` there. By default nginx keeps the first gigabyte for a slow visitor and reads on when the visitor has taken it, which can last longer than the limit.

Changes (Servers): on Node over HTTP/2, the other requests of a connection are answered while an answer of more than 10 MB goes out in one piece. Node refused them with `ENHANCE_YOUR_CALM`.
