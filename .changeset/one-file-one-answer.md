---
'fyrqo': patch
---

Changes (Servers): A static file that is replaced while the server runs is sent with its own date, tag and length, on Bun, Node, Deno and Rust. All of them now come from the same opened file as the bytes.

Changes (Servers): Static files cost less processor time on Bun and Node. Bun answers with a file of 2 KB about 1.8 times as often as before, and with one of 20 KB about 1.5 times. Large files are still sent without being read into memory.
