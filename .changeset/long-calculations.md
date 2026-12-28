---
"fyrqo": minor
---

Changes (Servers): on a Rust server, long calculations hold up no other request. A route that usually computes for more than a millisecond leaves the threads that answer the others, and only as many run at once as the server has processors for, one of each route always. Before, as many of them as there are worker threads stopped every other answer until one had ended.
